import { Controller, Get, Header } from '@nestjs/common';
import { UserId } from '../common/user-id.decorator.js';
import { ExportsService } from './exports.service.js';
@Controller('exports') export class ExportsController { constructor(private readonly service: ExportsService) {} @Get('json') @Header('content-type', 'application/json') @Header('content-disposition', 'attachment; filename="expenses.json"') json(@UserId() userId: string) { return this.service.json(userId); } @Get('excel') @Header('content-type', 'application/vnd.ms-excel') @Header('content-disposition', 'attachment; filename="expenses.xls"') excel(@UserId() userId: string) { return this.service.excel(userId); } }
