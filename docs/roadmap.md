# ExpensePilot — Features to add

Prioritized backlog based on a product comparison with Fold Money. Priority: **P0** = do next, **P1** = soon, **P2** = later.

## Current priorities (as of 2026-12-15)

Done since 2026-11-30: CI is green and deploys on every push to `main`; the live site answers `/health` and Google sign-in works; the AI assistant shipped through the shared agent platform (PR #8, with dates other than "now"); merchant rules, normalization and tags shipped.

1. [ ] **Live signed-in check** on the production site: Gmail sync (and a second sync for duplicates), AI chat totals vs. the dashboard, search/filters/export.
2. [ ] **Google OAuth verification** so other users don't see "Google hasn't verified this app" (needed only before opening sign-up beyond test users).
3. [x] **Split from Review** (equal split, you paid) — see Splits & friends below.
4. [ ] **Settle up via UPI deep link**, then group expenses.

## P0 — Smarter categorization (no new integrations needed)

- [x] **Merchant rules / learning from corrections**
  - [x] Migration 0008: `merchant_rules (id, user_id, merchant_key, merchant_name, category_id, subcategory_id, created_at, updated_at)`
  - [x] When a user recategorizes a transaction in Review, upsert a rule for that merchant
  - [x] Apply rules on Gmail import and on manual entry without a category (an explicit category wins)
  - [x] Rules list with delete under Categories (edit = delete and recategorize again)
  - [x] Add form "Auto (from your rules)" category (default for Expense and Investment): shows which rule applies as you type (`GET /merchant-rules/match`); with no matching rule, saving is blocked until a category is picked. Income keeps an explicit income category; transfers have none
  - [x] Undo for "Apply to others": a 10-second "Updated N … · Undo" toast; the Worker keeps previous categories (migration 0010, `merchant_rule_applications`) for 10 minutes, restores only rows not changed since, and the daily cron deletes records after a day
  - Decisions: a rule only pre-fills the category (marked "From your rule"); the transaction still waits in Review as PENDING, never auto-approved. After a recategorization the app asks "Apply to N other <Merchant> transactions?": Yes updates the category of both pending and approved ones (the count shows the split) without changing their review status; No only keeps the rule. Approving with the category already there does not create a rule.
- [x] **Merchant name normalization**
  - [x] Strip UPI/card/NEFT prefixes, reference numbers and bank codes (e.g. `UPI/DR/4123/ZOMATO/YESB` → `Zomato`)
  - [x] Store the raw text (`merchant_raw`) and the normalized name (`merchant`) on transactions
  - [x] Use the normalized name's key (`merchant_key`) for rules. Older rows get keys lazily; their text is not rewritten
- [x] **Tags** (`apps/worker/src/tags.ts`, `apps/web/src/Tags.tsx`)
  - [x] Migration 0013: `tags` (unique name per user) and `transaction_tags` tables
  - [x] Add/remove tags in add-expense and Review flows, and on each transaction in the list (chip input with autocomplete of existing tags)
  - [x] Filter transactions and dashboard by tag (e.g. `#goa-trip`): tag filter on Transactions, "Spending by tag" card on Home (`GET /tags/summary`)
  - [x] Tags are in the JSON export and deleted with the account
  - Decisions: names are normalized (`#Goa Trip` → `goa-trip`, max 32 chars); up to 10 tags per transaction and 300 per user. Removing a tag from a transaction keeps the tag for autocomplete; deleting a transaction removes its tag links.

## P1 — More ways to get data in

- [x] **CSV statement import** (generic column mapping + preview before import) — `apps/worker/src/statement-import.ts`, `apps/web/src/StatementImport.tsx`
  - Upload → Map columns → Preview → Import. Auto-detects date / narration / debit / credit / amount / Dr-Cr / balance columns (header row may sit below a bank preamble), dd/mm/yyyy, mm/dd/yyyy, yyyy-mm-dd and dd-MMM-yy dates, and Dr/Cr or signed amounts. Max 1 MB / 2,000 rows.
  - Rows are merchant-normalized, merchant rules pre-fill categories, and they land in the Review Inbox as PENDING with an `imported_messages` row (`provider = 'csv'`).
- [ ] **PDF statement import** for major banks/cards (HDFC, ICICI, SBI, Axis)
- [x] **Duplicate detection** across sources (Gmail + statement + manual) by amount, date and merchant — on statement import: same amount, date ±1 day and merchant key (or one key extending the other); duplicates are shown in the preview and skipped unless "Include anyway" is ticked
- [ ] **Android SMS parsing** in the mobile app (opt-in, on-device parsing)
- [ ] **Cash expenses** quick-add (widget or one-tap entry on mobile)

## P1 — Budgets and recurring payments

- [x] **Per-category budgets** (`user-features.ts`: monthly limit per category with progress on Home; the ₹80,000 fallback is gone — with no limit set, Home shows a "Set a monthly limit" prompt)
- [x] **Budget alerts** at 80% and 100% of a budget (`budget-alerts.ts`: Home banner with a count badge; a toast such as "You've used 85% of your Food budget" when a saved or approved expense crosses a threshold)
- [x] **Recurring payment detection** (`recurring.ts`: same merchant key, amounts within ±10%, weekly/monthly/yearly rhythm, at least 3 payments; computed on read)
  - [x] Subscriptions & EMIs list (Insights screen), with "Not recurring" to dismiss a false positive (persisted, migration 0015; undo and "Show again")
  - [x] Upcoming bills view (next expected date + amount, next 30 days)
  - [x] Alert on price increase of a subscription

## P1 — Splits & friends (our differentiator vs Fold)

- [x] Split directly from a Review Inbox item: "Split with friends" on the card, pick friends, approve; splits equally with you as the payer (`PATCH /review/:id/approve` with `split`). Unequal splits still go through Add
- [x] **Record settlements** with friends: full or partial, with history and undo (migration 0012)
- [ ] **Settle up via UPI deep link** (`upi://pay?...`) to pay or request a friend
- [ ] Group expenses (trips, flatmates) with group balances
- [ ] Reminders for outstanding friend balances

## P2 — Accounts and net worth

- [ ] Track balance per account (bank, credit card, wallet, cash) using the existing `accounts` table
- [ ] Credit card view: statement amount, due date, utilization
- [ ] Investments: manual entries for MF/stocks/FD/PPF
- [ ] Net worth dashboard (assets − liabilities) with monthly trend

## P2 — Analytics

- [x] Month-over-month spend by category (Insights screen; `analytics.ts`, computed server-side per user)
- [x] Top merchants
- [x] Savings rate (income − personal expense − investments) / income
- [x] Cash-flow chart (income vs expense, last 6 or 12 months, with a table view)
- [ ] Global search and filters (amount range, date, account, tag, category)

## P2 — AI assistant upgrades

- [x] Questions over spending using server-computed summaries; category-specific questions use the shared agent platform.
- [x] Find, edit and delete transactions from chat via the shared agent platform (approval card before every write; see `docs/SETUP.md`)
- [x] Support expense dates other than "now" (shared agent `occurredAt`)
- [ ] Budget suggestions based on past spending
- [x] Keep confirm-before-saving behavior for any write

## P2 — Integrations

- [ ] **ChatGPT connector via MCP.** Expose a remote MCP server so ChatGPT can read and (with approval) change the signed-in user's ExpensePilot data.
  - [ ] Decide scope: read-only first, or also add/edit transactions with approval in the app
  - [ ] Decide hosting: inside the Worker, or a separate service
  - [ ] OAuth sign-in that acts only as the linked user; per-user tokens, revocable from the app
  - [ ] Tools: list transactions, monthly summary, and proposed writes that need in-app confirmation
  - [ ] Privacy: document what is sent to ChatGPT and add it to the Data & permissions screen

## P2 — Account Aggregator (long term)

- [ ] Evaluate AA providers (Setu, Finvu, OneMoney) and FIU registration requirements
- [ ] Prototype consent flow against a provider sandbox
- [ ] Auto-sync bank/card transactions into the Review Inbox

## Privacy & trust (ongoing)

- [ ] Data & permissions screen: what we read (Gmail scopes), when last synced
- [ ] One-tap disconnect Gmail and delete imported data
- [x] Retention policy for `agent_drafts` (1 day) and `agent_audit` (90 days)
- [ ] Complete account export and deletion across the shared agent and Google; ExpensePilot financial data export and deletion are implemented, but agent conversations remain and Google access requires separate revocation.
