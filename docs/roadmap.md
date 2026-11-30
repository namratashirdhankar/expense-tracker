# ExpensePilot — Features to add

Prioritized backlog based on a product comparison with Fold Money. Priority: **P0** = do next, **P1** = soon, **P2** = later.

## Current priorities (as of 2026-11-30)

1. [ ] **Fix CI.** Browser e2e tests have failed on every push since 2026-10-17, so deploys to Cloudflare are skipped and the live site is stuck on the Oct 17 version.
   - [x] Make the "Add transaction" selector unambiguous (`apps/web/e2e/app.spec.ts:44`) (PR #3)
   - [x] Fix the split test timeout (`apps/web/e2e/app.spec.ts:86`): hidden switch input + save-bar overlap (PR #3)
   - [x] Give each Playwright project its own data so projects don't share state (PR #3)
   - [x] Run `apps/worker/src/agent.test.ts` in CI (AI assistant PR, `feat/ai-assistant`; the step is now "Run Worker unit tests")
2. [ ] **Verify the live site** after the deploy: `/health`, Google sign-in, dashboard, add expense, Review.
3. [ ] **Ship the AI assistant.** (branch `feat/ai-assistant`, see `docs/expense-agent.md`)
   - [x] Review and fix the agent code (confirm idempotency, origin/auth checks, model output validation)
   - [x] Retention cleanup: daily Cron Trigger deletes `agent_drafts` > 1 day and `agent_audit` > 90 days (migration 0007)
   - [x] Move the assistant entry point to the header so the bottom nav fits on a 360px phone
   - [x] Unit tests in CI and e2e tests that need no OpenAI key
   - [ ] Set `OPENAI_API_KEY` with `npx wrangler secret put OPENAI_API_KEY`
   - [ ] Merge the PR so the deploy job applies migrations 0006/0007 and deploys the Worker and cron
4. [x] **Merchant rules** (branch `feat/merchant-rules`, see P0 below)
5. [x] **Merchant name normalization and tags** (normalization on `feat/merchant-rules`, tags on `feat/tags`)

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
- [x] **Tags** (`PLAN.md` §3.6)
  - [x] Migration 0009: `tags (id, user_id, name, created_at)` and `transaction_tags (transaction_id, tag_id)`
  - [x] Add/remove tags as chips (with autocomplete) in add-expense and Review flows
  - [x] Filter transactions by tag (e.g. `#goa-trip`), tags in the CSV export, "Top tags" spend on Home
  - Decisions: tags are free-form and normalized (lowercase, spaces → `-`, letters/digits/`-`/`_`, max 32 chars, max 10 per transaction). Tags left on no transaction are deleted when tags are edited and never offered in autocomplete. The dashboard totals are not filtered by tag yet.

## P1 — More ways to get data in

- [ ] **CSV statement import** (generic column mapping + preview before import)
- [ ] **PDF statement import** for major banks/cards (HDFC, ICICI, SBI, Axis)
- [ ] **Duplicate detection** across sources (Gmail + statement + manual) by amount, date and merchant
- [ ] **Android SMS parsing** in the mobile app (opt-in, on-device parsing)
- [ ] **Cash expenses** quick-add (widget or one-tap entry on mobile)

## P1 — Budgets and recurring payments

- [ ] **Per-category budgets** (replace the single monthly limit; remove the hard-coded ₹80,000 fallback in `apps/worker/src/app-main.ts`)
- [ ] **Budget alerts** at 80% and 100% of a budget
- [ ] **Recurring payment detection** (same merchant, similar amount, regular interval)
  - [ ] Subscriptions & EMIs list
  - [ ] Upcoming bills view
  - [ ] Alert on price increase of a subscription

## P1 — Splits & friends (our differentiator vs Fold)

- [ ] Split directly from a Review Inbox item in one tap
- [ ] **Settle up via UPI deep link** (`upi://pay?...`) to pay or request a friend
- [ ] Group expenses (trips, flatmates) with group balances
- [ ] Reminders for outstanding friend balances

## P2 — Accounts and net worth

- [ ] Track balance per account (bank, credit card, wallet, cash) using the existing `accounts` table
- [ ] Credit card view: statement amount, due date, utilization
- [ ] Investments: manual entries for MF/stocks/FD/PPF
- [ ] Net worth dashboard (assets − liabilities) with monthly trend

## P2 — Analytics

- [ ] Month-over-month spend by category
- [ ] Top merchants
- [ ] Savings rate (income − personal expense) / income
- [ ] Cash-flow chart (income vs expense over time)
- [ ] Global search and filters (amount range, date, account, tag, category)

## P2 — AI assistant upgrades

- [ ] Questions over spending ("what did I spend on food last month?") using server-computed summaries
- [ ] Support expense dates other than "now"
- [ ] Budget suggestions based on past spending
- [ ] Keep confirm-before-saving behavior for any write

## P2 — Account Aggregator (long term)

- [ ] Evaluate AA providers (Setu, Finvu, OneMoney) and FIU registration requirements
- [ ] Prototype consent flow against a provider sandbox
- [ ] Auto-sync bank/card transactions into the Review Inbox

## Privacy & trust (ongoing)

- [ ] Data & permissions screen: what we read (Gmail scopes), when last synced
- [ ] One-tap disconnect Gmail and delete imported data
- [x] Retention policy for `agent_drafts` (1 day) and `agent_audit` (90 days)
- [ ] Full account data export and account deletion
