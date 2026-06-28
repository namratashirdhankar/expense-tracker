# Expense Tracker App Plan

## Context

The repository is currently a minimal `expense-tracker` project with only a README. The goal is to build an app that records expenses and organizes them by category, subcategory/tag, amount, source, and date.

New request: add a reminder feature for adding expenses, so users can be prompted to record expenses they may otherwise forget.

Latest request: after login, users should have explicit options to add and manage their own categories, tags, and sources before or while entering expenses. Tags are also treated as subcategories, and each tag/subcategory should support an optional spending limit.

Additional requested planning items: support exporting expense data as JSON or Excel, analyze category spending against per-category limits, and when a category is deleted, remap affected expenses to a default category instead of leaving them uncategorized.

Latest transaction-entry rule: users should only need to enter the transaction amount and select a subcategory/tag; the selected subcategory/tag must automatically link the transaction to its parent category.

## Approach

Build a full-stack web app using:
- **Frontend:** React running with Bun tooling.
- **Backend:** NestJS API running with Bun.
- **Database:** PostgreSQL.
- **Authentication:** login/accounts required in the first version.

Recommended high-level shape:
- Create a React web app for adding, listing, editing, deleting, filtering, and summarizing expenses.
- Create a NestJS REST API for authentication, expense, category, tag/subcategory, source, export, and limit management.
- Define an expense data model with date, amount, category, tag/subcategory, optional source/payment account, optional notes, owner user, and timestamps. The user-facing add-transaction flow should require only amount and subcategory/tag selection; category is derived from the selected subcategory/tag.
- Seed default categories such as `Need`, `Want`, and `Investment`, with tags/subcategories such as `Family`, `Shopping`, and `Grocery`.
- After login, show management options for the user to add, edit, and delete their own categories, tags/subcategories, and sources.
- Model each tag/subcategory as belonging to one parent category, so selecting a tag/subcategory automatically determines the category for the expense.
- Allow each category and tag/subcategory to have an optional user-defined spending limit, with reporting that compares actual spending against the configured limit.
- When a category is deleted, reassign existing expenses in that category to a user-owned default category before deleting or archiving the category.
- Scope all user-created expenses, categories, tags/subcategories, sources, exports, and limits to the logged-in user.
- Add basic reporting by month, category, tag/subcategory, source, category limit usage, and tag limit usage.
- Add export functionality so logged-in users can download their filtered or full expense data as JSON or Excel (`.xlsx`).
- Add expense-entry reminders tied to the logged-in user: in-app notifications, daily schedule, user-configurable after login, and always shown at the scheduled time regardless of whether an expense was already added that day.

## Files to modify

Likely files/directories to create or modify later:
- `README.md` — update setup and usage instructions.
- `package.json` / `bun.lockb` — workspace scripts and dependencies, if using a monorepo layout.
- `apps/web/` — React frontend application.
- `apps/api/` — NestJS backend application.
- `apps/api/src/auth/` — login/register/JWT authentication module.
- `apps/api/src/users/` — user entity/model and user lookup service.
- `apps/api/src/expenses/` — expense API module/controller/service.
- `apps/api/src/categories/` — user-scoped category API module/controller/service, including optional per-category spending limits and default-category remapping on delete.
- `apps/api/src/tags/` — user-scoped tag/subcategory API module/controller/service, including optional per-tag spending limits.
- `apps/api/src/sources/` — user-scoped expense source/payment account API module/controller/service.
- `apps/api/src/exports/` — export API/module for JSON and Excel downloads.
- `apps/api/src/reports/` — reporting API/module for category/tag spending versus configured limits.
- `apps/api/src/reminders/` — reminder preference API/module for storing each user's daily reminder time and enabled/disabled state.
- `apps/api/src/database/` — database configuration and migrations/schema.
- `.env.example` — documented environment variables for database/API configuration.

Current schema-only files:
- `db/schema.sql` — standalone PostgreSQL schema for the planned data model.
- `db/README.md` — schema table summary and apply command.

## Reuse

No reusable app code exists yet. Current repository only contains:
- `README.md`

When implementation begins, reuse the planned auth/session ownership model so reminder preferences, exports, category limits, and tag/subcategory limits are scoped to the logged-in user, like expenses/categories/tags/sources.

## Steps

- [x] Confirm target platform and technology stack: web app with React, Bun, NestJS, and a database.
- [x] Confirm exact database choice: PostgreSQL.
- [x] Confirm authentication requirement: login/accounts required.
- [x] Define category/tag/source behavior: each tag/subcategory belongs to one category; adding a transaction requires amount and tag/subcategory selection, and the category is automatically derived. Source can be optional or defaulted.
- [x] Define tag/subcategory limit behavior: each user-owned tag/subcategory can have an optional spending limit.
- [x] Define category limit behavior: each user-owned category can have an optional spending limit, and reports should compare actual category spending to that limit.
- [x] Define category deletion behavior: deleting a category should remap affected expenses to a user-owned default category.
- [x] Define export behavior: users should be able to export expenses as JSON or Excel files, using current filters when applicable.
- [ ] Create Bun-based monorepo structure for `apps/web` and `apps/api`.
- [x] Create standalone PostgreSQL database schema for users, expenses, user-scoped categories, user-scoped tags/subcategories with optional limit fields, user-scoped sources, and reminder preferences. Reminder preference fields should include user owner, enabled flag, daily time, timezone if needed, and timestamps.
- [x] Update standalone PostgreSQL database schema to include per-category limits and default-category handling.
- [x] Update standalone PostgreSQL database schema so tags/subcategories belong to categories and expenses automatically derive `category_id` from the selected `tag_id`.
- [ ] Implement database migrations in the future app structure when app creation begins.
- [ ] Seed default categories/tags such as Need, Want, Investment, Family, Shopping, and Grocery for each new user; default tag limits can start empty/null unless the user sets them.
- [ ] Implement NestJS auth APIs for register, login, and current user session using JWT.
- [ ] Implement NestJS CRUD APIs for expenses, categories including limits and default-category remapping on delete, tags/subcategories including limits, and sources.
- [ ] Implement JSON and Excel export APIs for full or filtered expense data.
- [ ] Implement React screens for expense create/list/edit/delete flows.
- [ ] Implement after-login management screens or modal options to add/edit/delete categories with spending limits, tags/subcategories with spending limits, and sources.
- [ ] Implement export UI controls for JSON and Excel downloads.
- [ ] Implement reminder settings UI available after login, allowing the user to enable/disable the reminder and choose the daily reminder time.
- [ ] Implement in-app notification behavior that always prompts the logged-in user at their configured scheduled time, regardless of whether they already added expenses that day.
- [ ] Implement filters and summary/report views.
- [ ] Add validation, formatting, API error handling, and basic tests.
- [ ] Update documentation.

## Verification

- Run the app locally.
- Add expenses by entering an amount and selecting a tag/subcategory; verify category is automatically linked from the selected tag/subcategory.
- Verify logged-in users can add, edit, and delete categories, tags/subcategories, and sources, and those options appear after login.
- Verify users can set, update, clear, and view a spending limit per category and per tag/subcategory.
- Verify deleting a category remaps affected expenses to the default category.
- Verify expenses can be listed, edited, deleted, filtered, and summarized correctly.
- Verify reports show category and tag/subcategory spending against configured limits.
- Verify users can export full and filtered expense data as JSON and Excel files.
- Verify reminders can be configured after login, persisted per user, and trigger as in-app notifications at the scheduled daily time.
- Verify reminders still appear even if the user has already added an expense that day.
- Run any tests/lint/build commands added by the chosen stack.
