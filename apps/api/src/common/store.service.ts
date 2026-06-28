import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import type { Category, Expense, ReminderPreference, Source, Tag, User } from '../models/expense-tracker.models.js';

const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();

@Injectable()
export class StoreService {
  private users = new Map<string, User>();
  private categories = new Map<string, Category>();
  private tags = new Map<string, Tag>();
  private sources = new Map<string, Source>();
  private expenses = new Map<string, Expense>();
  private reminders = new Map<string, ReminderPreference>();

  login(name: string, email: string) {
    const existing = [...this.users.values()].find((user) => user.email.toLowerCase() === email.toLowerCase());
    if (existing) return existing;
    const user: User = { id: id(), name, email };
    this.users.set(user.id, user);
    this.seedDefaults(user.id);
    return user;
  }

  bootstrap(userId: string) {
    return {
      categories: this.listCategories(userId),
      tags: this.listTags(userId),
      sources: this.listSources(userId),
      expenses: this.listExpenses(userId),
      categoryAnalysis: this.categoryLimitAnalysis(userId),
      reminder: this.reminders.get(userId),
    };
  }

  private seedDefaults(userId: string) {
    const needs = this.addCategory(userId, 'Need', null, true);
    const wants = this.addCategory(userId, 'Want', null, false);
    const investments = this.addCategory(userId, 'Investment', null, false);
    this.addTag(userId, needs.id, 'Grocery', null);
    this.addTag(userId, needs.id, 'Family', null);
    this.addTag(userId, wants.id, 'Shopping', null);
    this.addTag(userId, investments.id, 'Savings', null);
    this.addSource(userId, 'Cash');
    this.addSource(userId, 'Card');
    this.reminders.set(userId, { userId, enabled: false, dailyTime: '20:00', timezone: 'UTC' });
  }

  listCategories(userId: string) { return [...this.categories.values()].filter((item) => item.userId === userId && !item.archived); }
  addCategory(userId: string, name: string, limitAmount: number | null, isDefault = false) {
    if (!userId) throw new BadRequestException('Missing x-user-id header');
    if (isDefault) for (const category of this.categories.values()) if (category.userId === userId) category.isDefault = false;
    const category: Category = { id: id(), userId, name, limitAmount, isDefault, archived: false };
    this.categories.set(category.id, category);
    return category;
  }
  deleteCategory(userId: string, categoryId: string) {
    const category = this.categories.get(categoryId);
    if (!category || category.userId !== userId) throw new NotFoundException('Category not found');
    const defaultCategory = this.listCategories(userId).find((item) => item.isDefault && item.id !== categoryId);
    if (!defaultCategory) throw new BadRequestException('Create another default category before deleting this category');
    for (const tag of this.tags.values()) if (tag.userId === userId && tag.categoryId === categoryId) tag.categoryId = defaultCategory.id;
    for (const expense of this.expenses.values()) if (expense.userId === userId && expense.categoryId === categoryId) { expense.categoryId = defaultCategory.id; expense.updatedAt = now(); }
    this.categories.delete(categoryId);
  }

  listTags(userId: string) { return [...this.tags.values()].filter((item) => item.userId === userId && !item.archived); }
  addTag(userId: string, categoryId: string, name: string, limitAmount: number | null) {
    const category = this.categories.get(categoryId);
    if (!category || category.userId !== userId) throw new NotFoundException('Category not found');
    const tag: Tag = { id: id(), userId, categoryId, name, limitAmount, archived: false };
    this.tags.set(tag.id, tag);
    return tag;
  }

  listSources(userId: string) { return [...this.sources.values()].filter((item) => item.userId === userId && !item.archived); }
  addSource(userId: string, name: string) {
    const source: Source = { id: id(), userId, name, archived: false };
    this.sources.set(source.id, source);
    return source;
  }

  listExpenses(userId: string) { return [...this.expenses.values()].filter((item) => item.userId === userId); }
  addExpense(input: { userId: string; amount: number; tagId: string; sourceId?: string | null; notes?: string | null; expenseDate?: string }) {
    const tag = this.tags.get(input.tagId);
    if (!tag || tag.userId !== input.userId || tag.archived) throw new NotFoundException('Subcategory not found');
    if (input.sourceId) {
      const source = this.sources.get(input.sourceId);
      if (!source || source.userId !== input.userId) throw new NotFoundException('Source not found');
    }
    const timestamp = now();
    const expense: Expense = { id: id(), userId: input.userId, expenseDate: input.expenseDate || new Date().toISOString().slice(0, 10), amount: input.amount, categoryId: tag.categoryId, tagId: tag.id, sourceId: input.sourceId || null, notes: input.notes || null, createdAt: timestamp, updatedAt: timestamp };
    this.expenses.set(expense.id, expense);
    return expense;
  }

  categoryLimitAnalysis(userId: string) {
    return this.listCategories(userId).map((category) => {
      const spentAmount = this.listExpenses(userId).filter((expense) => expense.categoryId === category.id).reduce((sum, expense) => sum + expense.amount, 0);
      return { categoryId: category.id, categoryName: category.name, limitAmount: category.limitAmount, spentAmount, remainingAmount: category.limitAmount == null ? null : category.limitAmount - spentAmount, usedPercent: category.limitAmount ? Math.round((spentAmount / category.limitAmount) * 10000) / 100 : null };
    });
  }

  exportJson(userId: string) { return JSON.stringify(this.bootstrap(userId), null, 2); }
  exportExcelHtml(userId: string) {
    const rows = this.listExpenses(userId).map((expense) => `<tr><td>${expense.expenseDate}</td><td>${expense.amount}</td><td>${this.categories.get(expense.categoryId)?.name || ''}</td><td>${this.tags.get(expense.tagId)?.name || ''}</td><td>${expense.sourceId ? this.sources.get(expense.sourceId)?.name || '' : ''}</td><td>${expense.notes || ''}</td></tr>`).join('');
    return `<table><thead><tr><th>Date</th><th>Amount</th><th>Category</th><th>Subcategory</th><th>Source</th><th>Notes</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
}
