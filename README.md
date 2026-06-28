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
- Separate pages for each activity: Home, Categories & Tags, All Expenses, and Reports & Export.
- Home page focuses on adding expenses and shows the recent 5 expenses at the bottom.
- Add transactions with only amount and subcategory selection.
- Category is linked automatically from the selected subcategory.
- Manage categories, subcategories, and sources on the Categories & Tags page.
- Set category and subcategory limits.
- Add optional transaction notes.
- View category limit analysis.
- Export transactions as JSON or Excel-compatible `.xls`.

## Database

The standalone PostgreSQL schema is in `db/schema.sql`.
