import { BadRequestException, Body, Controller, HttpCode, Post, Req, UnauthorizedException } from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';
import { Throttle } from '@nestjs/throttler';
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { PrismaService } from './prisma.service';

const scrypt = promisify(scryptCallback);
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const google = new OAuth2Client();
const safeUser = (user: { id: string; email: string; name: string }) => ({ id: user.id, email: user.email, name: user.name });

@Controller('auth')
export class AuthController {
  constructor(private readonly prisma: PrismaService) {}

  private async session(user: { id: string; email: string; name: string }) {
    const token = randomBytes(32).toString('base64url');
    await this.prisma.session.create({ data: { tokenHash: digest(token), userId: user.id, expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) } });
    return { token, user: safeUser(user) };
  }
  private email(input: unknown) {
    const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new BadRequestException('Enter a valid email address.');
    return email;
  }
  private async passwordHash(password: string) {
    const salt = randomBytes(16).toString('hex');
    const hash = await scrypt(password, salt, 64) as Buffer;
    return `${salt}:${hash.toString('hex')}`;
  }
  private async verify(password: string, stored: string) {
    const [salt, hex] = stored.split(':');
    if (!salt || !hex) return false;
    const expected = Buffer.from(hex, 'hex');
    const actual = await scrypt(password, salt, 64) as Buffer;
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }
  private async newUser(email: string, name: string, auth: { passwordHash?: string; googleSub?: string }) {
    return this.prisma.user.create({ data: { email, name: name.slice(0, 100), ...auth, categories: { create: [
      { name: 'Food', icon: '🍜' }, { name: 'Travel', icon: '🚕' }, { name: 'Shopping', icon: '🛍️' },
      { name: 'Bills', icon: '💡' }, { name: 'Investment', icon: '📈' }, { name: 'Other', icon: '✨' },
    ] } } });
  }

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('register')
  async register(@Body() body: { email?: string; password?: string; name?: string }) {
    const email = this.email(body.email);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 100 || typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128) throw new BadRequestException('Enter a name and a password of 12–128 characters.');
    if (await this.prisma.user.findUnique({ where: { email } })) throw new BadRequestException('Unable to create this account.');
    try { return await this.session(await this.newUser(email, name, { passwordHash: await this.passwordHash(body.password) })); }
    catch { throw new BadRequestException('Unable to create this account.'); }
  }

  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Post('login') @HttpCode(200)
  async login(@Body() body: { email?: string; password?: string }) {
    const email = this.email(body.email);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user?.passwordHash || typeof body.password !== 'string' || body.password.length > 128 || !(await this.verify(body.password, user.passwordHash))) throw new UnauthorizedException('Invalid email or password.');
    return this.session(user);
  }

  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @Post('google') @HttpCode(200)
  async google(@Body() body: { idToken?: string }) {
    const audience = process.env.GOOGLE_WEB_CLIENT_ID;
    if (!audience) throw new BadRequestException('Google sign-in is not configured.');
    if (typeof body.idToken !== 'string' || body.idToken.length > 10000) throw new UnauthorizedException('Invalid Google token.');
    let payload;
    try { payload = (await google.verifyIdToken({ idToken: body.idToken, audience })).getPayload(); }
    catch { throw new UnauthorizedException('Invalid Google token.'); }
    if (!payload?.sub || !payload.email || !payload.email_verified) throw new UnauthorizedException('A verified Google email is required.');
    let user = await this.prisma.user.findUnique({ where: { googleSub: payload.sub } });
    if (!user) {
      const email = this.email(payload.email);
      if (await this.prisma.user.findUnique({ where: { email } })) throw new BadRequestException('This email already has an account. Sign in using its original method.');
      try { user = await this.newUser(email, payload.name?.trim() || email.split('@')[0], { googleSub: payload.sub }); }
      catch { throw new BadRequestException('Unable to create this account.'); }
    }
    return this.session(user);
  }

  @Post('logout') @HttpCode(200)
  async logout(@Req() req: any) {
    const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (token) await this.prisma.session.deleteMany({ where: { tokenHash: digest(token) } });
    return { ok: true };
  }
}
