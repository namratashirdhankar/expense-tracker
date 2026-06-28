import { Body, Controller, Get, Post } from '@nestjs/common';
import { UserId } from '../common/user-id.decorator.js';
import { CreateExpenseDto } from './expenses.dto.js';
import { ExpensesService } from './expenses.service.js';
@Controller('expenses') export class ExpensesController { constructor(private readonly service: ExpensesService) {} @Get() list(@UserId() userId: string) { return this.service.list(userId); } @Post() create(@UserId() userId: string, @Body() dto: CreateExpenseDto) { return this.service.create(userId, dto); } }
