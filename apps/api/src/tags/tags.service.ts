import { Injectable } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
import { CreateTagDto } from './tags.dto.js';
@Injectable() export class TagsService { constructor(private readonly store: StoreService) {} list(userId: string) { return this.store.listTags(userId); } create(userId: string, dto: CreateTagDto) { return this.store.addTag(userId, dto.categoryId, dto.name, dto.limitAmount ?? null); } }
