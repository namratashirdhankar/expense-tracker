import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { UserId } from '../common/user-id.decorator.js';
import { CategoriesService } from './categories.service.js';
import { CreateCategoryDto } from './categories.dto.js';
@Controller('categories') export class CategoriesController { constructor(private readonly service: CategoriesService) {} @Get() list(@UserId() userId: string) { return this.service.list(userId); } @Post() create(@UserId() userId: string, @Body() dto: CreateCategoryDto) { return this.service.create(userId, dto); } @Delete(':id') remove(@UserId() userId: string, @Param('id') id: string) { return this.service.remove(userId, id); } }
