import { Injectable } from '@nestjs/common';
import { StoreService } from '../common/store.service.js';
@Injectable() export class ExportsService { constructor(private readonly store: StoreService) {} json(userId: string) { return this.store.exportJson(userId); } excel(userId: string) { return this.store.exportExcelHtml(userId); } }
