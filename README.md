# expense-tracker

Expense tracker built with Bun.js.

## Run locally

Install Bun, then run:

```bash
bun install
bun run dev
```

Open http://localhost:3000.

## Current app behavior

- Login creates or reuses a demo user by email.
- Add transactions with only amount and subcategory selection.
- Category is linked automatically from the selected subcategory.
- Add categories, subcategories, and sources after login.
- Set category and subcategory limits.
- Add optional transaction notes.
- View category limit analysis.
- Export transactions as JSON or Excel-compatible `.xls`.

## Database

The standalone PostgreSQL schema is in `db/schema.sql`.
