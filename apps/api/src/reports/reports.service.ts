import { Injectable } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
@Injectable() export class ReportsService { constructor(private readonly store: StoreService) {} categoryLimits(userId: string) { return this.store.categoryLimitAnalysis(userId); } }
