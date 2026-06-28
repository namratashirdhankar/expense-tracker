import { IsNumber, IsOptional, IsString, IsUUID, Min } from 'class-validator';
export class CreateTagDto { @IsUUID() categoryId!: string; @IsString() name!: string; @IsOptional() @IsNumber() @Min(0) limitAmount?: number | null; }
