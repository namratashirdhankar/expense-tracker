import { Injectable } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
import { CreateExpenseDto } from './expenses.dto.js';
@Injectable() export class ExpensesService { constructor(private readonly store: StoreService) {} list(userId: string) { return this.store.listExpenses(userId); } create(userId: string, dto: CreateExpenseDto) { return this.store.addExpense({ userId, amount: dto.amount, tagId: dto.tagId, sourceId: dto.sourceId, notes: dto.notes, expenseDate: dto.expenseDate }); } }
