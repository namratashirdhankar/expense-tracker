# expense-tracker

Expense tracker with a React frontend and NestJS backend, both runnable with Bun package scripts.

## Structure

```text
apps/web    React + Vite frontend
apps/api    NestJS backend using MVC-style modules, controllers, services, DTOs, and models
db          Standalone PostgreSQL schema
```

## Run locally

Install Bun, then run:

```bash
bun install
bun run dev:api
bun run dev:web
```

Open http://localhost:5173.

## Current app behavior

- Separate pages for each activity: Home, Categories & Tags, All Expenses, and Reports & Export.
- Home page focuses on adding expenses and shows the recent 5 expenses at the bottom.
- Add transactions with only amount and subcategory selection.
- Category is linked automatically from the selected subcategory in the backend service.
- Manage categories, subcategories, and sources on the Categories & Tags page.
- Set category and subcategory limits.
- Add optional transaction notes.
- View category limit analysis.
- Export transactions as JSON or Excel-compatible `.xls`.

## Backend MVC layout

Each domain is split by responsibility:

- Controller: HTTP routes
- Service: business logic
- DTO: request validation shape
- Models: shared TypeScript data types

The current backend uses an in-memory store to support app development. The standalone PostgreSQL schema remains in `db/schema.sql` for database implementation.
