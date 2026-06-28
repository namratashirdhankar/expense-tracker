import { IsNumber, IsOptional, IsString, IsUUID, Min } from 'class-validator';
export class CreateExpenseDto { @IsNumber() @Min(0.01) amount!: number; @IsUUID() tagId!: string; @IsOptional() @IsUUID() sourceId?: string | null; @IsOptional() @IsString() notes?: string | null; @IsOptional() @IsString() expenseDate?: string; }
