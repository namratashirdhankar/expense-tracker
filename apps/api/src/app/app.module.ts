import { Module } from '@nestjs/common';
import { CommonModule } from '../common/common.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CategoriesModule } from '../categories/categories.module.js';
import { ExpensesModule } from '../expenses/expenses.module.js';
import { ExportsModule } from '../exports/exports.module.js';
import { RemindersModule } from '../reminders/reminders.module.js';
import { ReportsModule } from '../reports/reports.module.js';
import { SourcesModule } from '../sources/sources.module.js';
import { TagsModule } from '../tags/tags.module.js';
import { UsersModule } from '../users/users.module.js';

@Module({
  imports: [CommonModule, AuthModule, UsersModule, CategoriesModule, TagsModule, SourcesModule, ExpensesModule, ReportsModule, ExportsModule, RemindersModule],
})
export class AppModule {}
