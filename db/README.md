# Expense Tracker Database Schema

This folder contains only the database schema for the planned Expense Tracker app. It does not create a frontend or backend app.

## Tables

- `users` — account records.
- `categories` — user-scoped expense categories with optional `limit_amount` spending limit and `is_default` for category-delete remapping.
- `tags` — user-scoped tags/subcategories with optional `limit_amount` spending limit.
- `sources` — user-scoped payment/source records.
- `expenses` — user-owned expenses linked to category, optional tag/subcategory, source, and optional free-text notes.
- `reminder_preferences` — one daily reminder setting per user.
- `category_monthly_limit_analysis` — view for monthly category spending compared with each category's configured limit.

All user data tables include `user_id` so records are scoped to the logged-in user.

Category deletion is protected by a trigger: before a category is deleted, expenses in that category are remapped to another default category for the same user. If no other default category exists, the delete is rejected.

## Apply locally

```bash
psql "$DATABASE_URL" -f db/schema.sql
```
