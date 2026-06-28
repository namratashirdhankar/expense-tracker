# Database structure

The initial PostgreSQL schema includes:

- `users` — account owner records.
- `categories` — user-scoped expense categories.
- `tags` — user-scoped tags/subcategories with optional `limit_amount`.
- `sources` — user-scoped payment/source records.
- `expenses` — user-owned expenses linked to category, optional tag/subcategory, and source.
- `reminder_preferences` — one daily reminder setting per user.

All business records include `user_id` to keep data scoped to the logged-in user.
