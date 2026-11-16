import { Injectable, NestMiddleware, UnauthorizedException } from '@nestjs/common';
import { createHash } from 'crypto';
import { PrismaService } from './prisma.service';

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(private readonly prisma: PrismaService) {}
  async use(req: any, _res: any, next: () => void) {
    const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token || token.length > 128) throw new UnauthorizedException('Sign in required.');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const session = await this.prisma.session.findUnique({ where: { tokenHash }, include: { user: true } });
    if (!session || session.expiresAt <= new Date()) throw new UnauthorizedException('Session expired. Please sign in again.');
    req.user = { id: session.user.id, name: session.user.name, email: session.user.email };
    next();
  }
}
