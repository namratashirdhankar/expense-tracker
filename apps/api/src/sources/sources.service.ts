import { Injectable } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
import { CreateSourceDto } from './sources.dto.js';
@Injectable() export class SourcesService { constructor(private readonly store: StoreService) {} list(userId: string) { return this.store.listSources(userId); } create(userId: string, dto: CreateSourceDto) { return this.store.addSource(userId, dto.name); } }
