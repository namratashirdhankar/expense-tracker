import { Injectable } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
import { LoginDto } from './auth.dto.js';
@Injectable() export class AuthService { constructor(private readonly store: StoreService) {} login(dto: LoginDto) { return this.store.login(dto.name, dto.email); } }
