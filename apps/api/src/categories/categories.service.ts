import { Injectable } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
import { CreateCategoryDto } from './categories.dto.js';
@Injectable() export class CategoriesService { constructor(private readonly store: StoreService) {} list(userId: string) { return this.store.listCategories(userId); } create(userId: string, dto: CreateCategoryDto) { return this.store.addCategory(userId, dto.name, dto.limitAmount ?? null, dto.isDefault ?? false); } remove(userId: string, id: string) { this.store.deleteCategory(userId, id); return { ok: true }; } }
