# Expense Tracker App Plan

## Context

The repository is currently a minimal `expense-tracker` project with only a README. The goal is to build an app that records expenses and organizes them by category, subcategory/tag, amount, source, and date.

New request: add a reminder feature for adding expenses, so users can be prompted to record expenses they may otherwise forget.

Latest request: after login, users should have explicit options to add and manage their own categories, tags, and sources before or while entering expenses. Tags are also treated as subcategories, and each tag/subcategory should support an optional spending limit.

## Approach

Build a full-stack web app using:
- **Frontend:** React running with Bun tooling.
- **Backend:** NestJS API running with Bun.
- **Database:** PostgreSQL.
- **Authentication:** login/accounts required in the first version.

Recommended high-level shape:
- Create a React web app for adding, listing, editing, deleting, filtering, and summarizing expenses.
- Create a NestJS REST API for authentication, expense, category, tag/subcategory, source, and tag limit management.
- Define an expense data model with date, amount, category, tag/subcategory, source/payment account, optional notes, owner user, and timestamps.
- Seed default categories such as `Need`, `Want`, and `Investment`, with tags/subcategories such as `Family`, `Shopping`, and `Grocery`.
- After login, show management options for the user to add, edit, and delete their own categories, tags/subcategories, and sources.
- Allow each tag/subcategory to have an optional user-defined spending limit, with reporting that compares actual spending against the configured limit.
- Scope all user-created expenses, categories, tags/subcategories, sources, and limits to the logged-in user.
- Add basic reporting by month, category, tag/subcategory, source, and tag limit usage.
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
- `apps/api/src/categories/` — user-scoped category API module/controller/service.
- `apps/api/src/tags/` — user-scoped tag/subcategory API module/controller/service, including optional per-tag spending limits.
- `apps/api/src/sources/` — user-scoped expense source/payment account API module/controller/service.
- `apps/api/src/reminders/` — reminder preference API/module for storing each user's daily reminder time and enabled/disabled state.
- `apps/api/src/database/` — database configuration and migrations/schema.
- `.env.example` — documented environment variables for database/API configuration.

Current schema-only files:
- `db/schema.sql` — standalone PostgreSQL schema for the planned data model.
- `db/README.md` — schema table summary and apply command.

## Reuse

No reusable app code exists yet. Current repository only contains:
- `README.md`

When implementation begins, reuse the planned auth/session ownership model so reminder preferences and tag/subcategory limits are scoped to the logged-in user, like expenses/categories/tags/sources.

## Steps

- [x] Confirm target platform and technology stack: web app with React, Bun, NestJS, and a database.
- [x] Confirm exact database choice: PostgreSQL.
- [x] Confirm authentication requirement: login/accounts required.
- [x] Define category/tag/source behavior: one category, optional tag/subcategory, and one source per expense; defaults are created for each user and user-customizable.
- [x] Define tag/subcategory limit behavior: each user-owned tag/subcategory can have an optional spending limit.
- [ ] Create Bun-based monorepo structure for `apps/web` and `apps/api`.
- [x] Create standalone PostgreSQL database schema for users, expenses, user-scoped categories, user-scoped tags/subcategories with optional limit fields, user-scoped sources, and reminder preferences. Reminder preference fields should include user owner, enabled flag, daily time, timezone if needed, and timestamps.
- [ ] Implement database migrations in the future app structure when app creation begins.
- [ ] Seed default categories/tags such as Need, Want, Investment, Family, Shopping, and Grocery for each new user; default tag limits can start empty/null unless the user sets them.
- [ ] Implement NestJS auth APIs for register, login, and current user session using JWT.
- [ ] Implement NestJS CRUD APIs for expenses, categories, tags/subcategories including limits, and sources.
- [ ] Implement React screens for expense create/list/edit/delete flows.
- [ ] Implement after-login management screens or modal options to add/edit/delete categories, tags/subcategories with spending limits, and sources.
- [ ] Implement reminder settings UI available after login, allowing the user to enable/disable the reminder and choose the daily reminder time.
- [ ] Implement in-app notification behavior that always prompts the logged-in user at their configured scheduled time, regardless of whether they already added expenses that day.
- [ ] Implement filters and summary/report views.
- [ ] Add validation, formatting, API error handling, and basic tests.
- [ ] Update documentation.

## Verification

- Run the app locally.
- Add expenses with different categories, tags/subcategories, sources, amounts, optional notes, and dates.
- Verify logged-in users can add, edit, and delete categories, tags/subcategories, and sources, and those options appear after login.
- Verify users can set, update, clear, and view a spending limit per tag/subcategory.
- Verify expenses can be listed, edited, deleted, filtered, and summarized correctly.
- Verify reports show tag/subcategory spending against configured limits.
- Verify reminders can be configured after login, persisted per user, and trigger as in-app notifications at the scheduled daily time.
- Verify reminders still appear even if the user has already added an expense that day.
- Run any tests/lint/build commands added by the chosen stack.
