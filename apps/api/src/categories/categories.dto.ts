import { IsBoolean, IsNumber, IsOptional, IsString, Min } from 'class-validator';
export class CreateCategoryDto { @IsString() name!: string; @IsOptional() @IsNumber() @Min(0) limitAmount?: number | null; @IsOptional() @IsBoolean() isDefault?: boolean; }
