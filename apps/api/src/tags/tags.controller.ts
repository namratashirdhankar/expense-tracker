import { Body, Controller, Get, Post } from '@nestjs/common';
import { UserId } from '../common/user-id.decorator.js';
import { CreateTagDto } from './tags.dto.js';
import { TagsService } from './tags.service.js';
@Controller('tags') export class TagsController { constructor(private readonly service: TagsService) {} @Get() list(@UserId() userId: string) { return this.service.list(userId); } @Post() create(@UserId() userId: string, @Body() dto: CreateTagDto) { return this.service.create(userId, dto); } }
