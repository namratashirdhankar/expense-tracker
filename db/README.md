# Expense Tracker Database Schema

This folder contains only the database schema for the planned Expense Tracker app. It does not create a frontend or backend app.

## Tables

- `users` — account records.
- `categories` — user-scoped expense categories.
- `tags` — user-scoped tags/subcategories with optional `limit_amount` spending limit.
- `sources` — user-scoped payment/source records.
- `expenses` — user-owned expenses linked to category, optional tag/subcategory, source, and optional free-text notes.
- `reminder_preferences` — one daily reminder setting per user.

All user data tables include `user_id` so records are scoped to the logged-in user.

## Apply locally

```bash
psql "$DATABASE_URL" -f db/schema.sql
```
