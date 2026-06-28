import { Body, Controller, Get, Post } from '@nestjs/common';
import { UserId } from '../common/user-id.decorator.js';
import { CreateSourceDto } from './sources.dto.js';
import { SourcesService } from './sources.service.js';
@Controller('sources') export class SourcesController { constructor(private readonly service: SourcesService) {} @Get() list(@UserId() userId: string) { return this.service.list(userId); } @Post() create(@UserId() userId: string, @Body() dto: CreateSourceDto) { return this.service.create(userId, dto); } }
