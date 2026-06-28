import { Body, Controller, Post } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { LoginDto } from './auth.dto.js';
@Controller('auth') export class AuthController { constructor(private readonly service: AuthService) {} @Post('login') login(@Body() dto: LoginDto) { return this.service.login(dto); } }
