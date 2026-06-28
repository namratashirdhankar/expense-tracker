import { Controller, Get } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
import { UserId } from '../common/user-id.decorator.js';
@Controller('users') export class UsersController { constructor(private readonly store: StoreService) {} @Get('me/bootstrap') bootstrap(@UserId() userId: string) { return this.store.bootstrap(userId); } }
