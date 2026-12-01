# ExpensePilot — Features to add

Prioritized backlog based on a product comparison with Fold Money. Priority: **P0** = do next, **P1** = soon, **P2** = later.

## Current priorities (as of 2026-11-30)

1. [ ] **Fix CI.** Browser e2e tests have failed on every push since 2026-10-17, so deploys to Cloudflare are skipped and the live site is stuck on the Oct 17 version.
   - [x] Make the "Add transaction" selector unambiguous (`apps/web/e2e/app.spec.ts:44`) (PR #3)
   - [x] Fix the split test timeout (`apps/web/e2e/app.spec.ts:86`): hidden switch input + save-bar overlap (PR #3)
   - [x] Give each Playwright project its own data so projects don't share state (PR #3)
   - [x] Run `apps/worker/src/agent.test.ts` in CI (AI assistant PR, `feat/ai-assistant`)
2. [ ] **Verify the live site** after the deploy: `/health`, Google sign-in, dashboard, add expense, Review.
3. [ ] **Ship the AI assistant.** (branch `feat/ai-assistant`, see `docs/expense-agent.md`)
   - [x] Review and fix the agent code (confirm idempotency, origin/auth checks, model output validation)
   - [x] Retention cleanup: daily Cron Trigger deletes `agent_drafts` > 1 day and `agent_audit` > 90 days (migration 0007)
   - [x] Move the assistant entry point to the header so the bottom nav fits on a 360px phone
   - [x] Unit tests in CI and e2e tests that need no OpenAI key
   - [ ] Set `OPENAI_API_KEY` with `npx wrangler secret put OPENAI_API_KEY`
   - [ ] Merge the PR so the deploy job applies migrations 0006/0007 and deploys the Worker and cron
4. [ ] **Merchant rules** (see P0 below)
5. [ ] **Merchant name normalization and tags** (see P0 below)

## P0 — Smarter categorization (no new integrations needed)

- [ ] **Merchant rules / learning from corrections**
  - [ ] Migration: `merchant_rules (id, user_id, merchant_key, category_id, subcategory_id, created_at, updated_at)`
  - [ ] When a user recategorizes a transaction in Review, upsert a rule for that merchant
  - [ ] Apply rules automatically on Gmail import and manual entry
  - [ ] Settings screen to view/edit/delete rules
- [ ] **Merchant name normalization**
  - [ ] Strip UPI/card/NEFT prefixes, reference numbers and bank codes (e.g. `UPI/DR/4123/ZOMATO/YESB` → `Zomato`)
  - [ ] Store both `raw_description` and `merchant_name` on transactions
  - [ ] Use normalized name as the `merchant_key` for rules
- [ ] **Tags** (planned in `PLAN.md` §3.6, not yet in schema)
  - [ ] Migration: `tags` and `transaction_tags` tables
  - [ ] Add/remove tags in add-expense and Review flows
  - [ ] Filter transactions and dashboard by tag (e.g. `#goa-trip`)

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
