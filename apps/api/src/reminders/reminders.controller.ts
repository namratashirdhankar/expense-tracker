import { Controller, Get } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
import { UserId } from '../common/user-id.decorator.js';
@Controller('reminders') export class RemindersController { constructor(private readonly store: StoreService) {} @Get() get(@UserId() userId: string) { return this.store.bootstrap(userId).reminder; } }
