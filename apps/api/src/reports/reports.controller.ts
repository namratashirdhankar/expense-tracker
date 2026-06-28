import { Controller, Get } from '@nestjs/common';
import { UserId } from '../common/user-id.decorator.js';
import { ReportsService } from './reports.service.js';
@Controller('reports') export class ReportsController { constructor(private readonly service: ReportsService) {} @Get('category-limits') categoryLimits(@UserId() userId: string) { return this.service.categoryLimits(userId); } }
