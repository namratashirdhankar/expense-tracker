> **Status note (2026-12-15):** this is the original plan. The app was built on Cloudflare Workers + D1 instead of NestJS/PostgreSQL, and most features below are implemented. Track current status in [docs/roadmap.md](docs/roadmap.md).

# Expense Tracker — Product & Technical Plan

## 1. Product vision

Build a personal finance tracker inspired by the useful parts of Fold and Splitwise, but with more control over categories, automation, review, and friend expenses.

The app should answer these questions quickly:

- How much did I earn this month?
- How much did I actually spend?
- Where did my money go?
- How much did I invest?
- How much money do friends owe me?
- How much do I owe friends?
- Which imported transactions still need review?
- How much am I saving each month?

A key principle is that **money paid on behalf of a friend is not fully a personal expense**. The app must separate the payment amount from the user's actual share and receivable/payable balance.

---

## 2. Core user flow

1. User signs in.
2. Salary and other income can be entered manually or configured as recurring.
3. Transactions can come from:
   - manual entry
   - Gmail transaction emails
   - future CSV/statement import
4. Imported transactions enter a **Review Inbox**.
5. The app suggests category/subcategory based on merchant rules and previous corrections.
6. User reviews once and can:
   - approve
   - change category
   - add/edit tags
   - mark as transfer/investment/refund
   - split with friends
7. Approved transactions appear in dashboard and analytics.
8. Friend balances update automatically when a transaction is split.
9. Settlements reduce outstanding balances without being counted as income or expense.

---

## 3. Feature scope

### 3.1 Authentication

- Register/login.
- JWT-based authentication.
- Every transaction, friend, category, rule, account, reminder, and setting belongs to the logged-in user.

### 3.2 Income

Support:

- salary
- bonus
- freelance income
- interest
- refunds/reimbursements
- other income

Important distinction:

- friend settlement received is **not income**
- refund can reverse/reduce an earlier expense
- internal transfer is **not income or expense**

Later, allow recurring salary configuration.

### 3.3 Transactions

Transaction types:

- INCOME
- EXPENSE
- INVESTMENT
- TRANSFER
- REFUND
- FRIEND_EXPENSE
- SETTLEMENT_RECEIVED
- SETTLEMENT_PAID

Each transaction can contain:

- amount
- date/time
- description
- merchant
- type
- category
- subcategory
- tags
- payment account/card
- source
- review status
- notes
- import metadata

Review states:

- PENDING
- APPROVED
- NEEDS_ATTENTION
- EXCLUDED

### 3.4 Custom categories

Users must be able to add, edit, archive, and manage their own categories.

Example:

- Food
- Rent
- Shopping
- Travel
- Groceries
- Bills
- Medical
- Entertainment
- Subscriptions
- Gifts
- Investment
- Salary
- Other

Each category may have:

- name
- icon
- type: income / expense / both
- optional monthly budget/limit
- active/archive state
- default/fallback marker

### 3.5 Subcategories

Support category -> subcategory hierarchy.

Example:

Food
- Dining
- Delivery
- Groceries

Travel
- Cab
- Train
- Flight
- Hotel

Shopping
- Clothing
- Electronics
- Home

A subcategory belongs to one parent category.

For quick manual entry, selecting a subcategory should automatically determine the parent category.

### 3.6 Tags

Tags are separate from categories.

Example:

- Friends
- Weekend
- Work
- Vacation
- Birthday
- Reimbursable

A transaction may have multiple tags.

This gives flexible filtering without making the category structure messy.

---

## 4. Friend expenses — Splitwise-style behavior

### Supported cases

- I paid and a friend owes me.
- Friend paid and I owe them.
- Split equally.
- Split by exact amount.
- Split by percentage.
- Split by shares.

Example:

Restaurant bill = ₹3,000

- Me = ₹1,000
- Friend A = ₹1,000
- Friend B = ₹1,000
- Paid by me

Result:

- card/payment transaction = ₹3,000
- my actual personal expense = ₹1,000
- Friend A owes me = ₹1,000
- Friend B owes me = ₹1,000

The dashboard must not report ₹3,000 as my personal food spending.

### Settlements

When a friend returns money:

- create settlement record
- reduce friend balance
- do not treat it as salary/income

Friend screen should show:

- current balance
- transaction history
- amount owed to me
- amount I owe
- settle-up action

---

## 5. Gmail transaction import

The user has created a dedicated email account for this workflow.

### Goal

Use Gmail as an automatic transaction source so card/bank expense emails can be imported, categorized, and reviewed once.

### Flow

Gmail OAuth
-> read finance/transaction emails
-> detect supported bank/card template
-> extract transaction
-> deduplicate
-> categorize
-> add to Review Inbox
-> user approves/corrects

### Extract where available

- amount
- currency
- merchant
- date/time
- bank/card
- masked card/account digits
- debit/credit indication
- email message ID
- sender
- subject

### Import safety

- Prefer Gmail read-only access.
- Do not send/delete emails.
- Store only the fields needed for the finance record where possible.
- Keep provider message ID for deduplication.
- Do not import the same transaction twice.

### Categorization priority

1. User-defined merchant rule.
2. Previously learned correction.
3. Known merchant mapping.
4. Keyword/rule-based classifier.
5. Optional AI classification.
6. Uncategorized.

Example:

SWIGGY -> Food > Delivery

If the user changes TOIT to Food > Dining, create/update a merchant rule so future TOIT transactions can be categorized automatically.

---

## 6. Review Inbox

This is a core screen.

Each imported item should show:

- amount
- merchant
- date
- source/card
- suggested category
- confidence/status

Available actions:

- Approve
- Change category
- Change subcategory
- Add tags
- Split
- Mark as investment
- Mark as transfer
- Mark as refund
- Exclude
- Merge/resolve duplicate

Support bulk approval for high-confidence transactions.

---

## 7. Accounts and payment sources

Track payment sources separately from expense categories.

Examples:

- HDFC Diners Club
- UPI
- Bank account
- Cash
- Other credit card

Fields:

- name
- type
- provider
- masked identifier
- active/inactive

No full card numbers or banking passwords should be stored.

---

## 8. Dashboard

Monthly summary should show:

- total income
- actual personal expenses
- investments
- friend receivables
- friend payables
- net friend balance
- savings
- savings rate
- pending review count

Suggested formula:

Net savings = income - personal expenses - investments

Friend receivables/payables should be shown separately rather than distorting personal spending.

Dashboard sections:

- monthly summary cards
- expense-by-category chart
- spending trend
- budget/limit progress
- recent transactions
- pending review transactions
- friends who owe me / friends I owe

---

## 9. Analytics

Support:

- month-over-month expense comparison
- category breakdown
- subcategory breakdown
- merchant breakdown
- account/card breakdown
- income vs expense
- savings rate
- investment amount
- category limit usage
- largest transactions
- friend-related balances

Filters:

- date range
- category
- subcategory
- tag
- account/card
- transaction type
- friend
- source
- review status

---

## 10. Budgets and limits

Allow optional monthly limits on:

- categories
- subcategories

Examples:

Food budget = ₹10,000/month
Shopping budget = ₹5,000/month

Show:

- amount spent
- amount remaining
- percentage used
- over-budget status

---

## 11. Export

Support:

- JSON
- CSV
- Excel (.xlsx)

Exports should respect active filters when requested.

Later, add a monthly report export.

---

## 12. Reminders

Optional user-configurable reminder:

- enabled/disabled
- daily reminder time
- timezone

Purpose:

- remind user to review pending imported transactions
- optionally remind user to add cash/manual expenses

Avoid making reminders dependent only on whether an expense was entered that day.

---

## 13. Recommended technology

### Frontend

- React
- TypeScript
- Vite
- Tailwind CSS
- TanStack Query
- React Hook Form
- Zod
- Recharts

### Backend

- NestJS
- TypeScript
- REST API
- JWT auth
- Zod or class-validator for request validation

### Database

- PostgreSQL
- Prisma ORM

### Local development

- Docker
- Docker Compose

### Testing

- Jest / Vitest
- Supertest for API tests

### CI

- GitHub Actions

### Deployment

No Kubernetes.

Use the existing Cloudflare account for:

- frontend on Cloudflare Pages
- DNS/domain
- HTTPS/CDN

For the NestJS API, use a standard Node-compatible hosting platform rather than forcing NestJS into Cloudflare Workers.

Use managed PostgreSQL for production.

Cloudflare R2 can be added later if receipt/file storage is needed.

---

## 14. Proposed repository structure

```text
expense-tracker/
├── apps/
│   ├── web/
│   │   └── React frontend
│   └── api/
│       └── NestJS backend
├── packages/
│   ├── types/
│   ├── validation/
│   └── utils/
├── db/
│   ├── schema.sql
│   └── README.md
├── docs/
│   ├── architecture.md
│   └── gmail-import.md
├── docker-compose.yml
├── .env.example
├── README.md
└── PLAN.md
```

---

## 15. Proposed database model

Main entities:

- users
- transactions
- categories
- subcategories
- tags
- transaction_tags
- accounts
- friends
- transaction_splits
- settlements
- merchant_rules
- imported_messages
- reminder_preferences

### Key relationships

User
- has many transactions
- has many categories
- has many subcategories
- has many tags
- has many accounts
- has many friends
- has many merchant rules

Category
- belongs to user
- has many subcategories

Transaction
- belongs to user
- optionally belongs to category/subcategory/account
- has many tags
- may have split records
- may originate from an imported email

Friend
- belongs to user
- participates in splits and settlements

Imported message
- belongs to user
- stores provider/message ID
- links to created transaction
- supports deduplication

---

## 16. Important accounting rules

These rules should be implemented centrally and covered by tests.

1. A transfer between the user's own accounts is not an expense.
2. A friend repayment is not income.
3. A refund should reduce/reverse expense impact where applicable.
4. A shared bill paid entirely by the user must count only the user's split as personal expense.
5. Money owed by friends is a receivable, not spending.
6. Money the user owes friends is a payable.
7. Investments should be tracked separately from consumption expenses.
8. Imported email duplicates must not create duplicate transactions.
9. Archived categories must remain attached to historical transactions.
10. Deleting/archiving categories must not destroy transaction history.

---

## 17. MVP roadmap

### Phase 1 — Foundation

- [ ] Create monorepo.
- [ ] React frontend.
- [ ] NestJS API.
- [ ] PostgreSQL + Prisma.
- [ ] Docker Compose.
- [ ] Register/login/JWT.
- [ ] Basic account settings.

### Phase 2 — Personal finance

- [ ] Income.
- [ ] Manual transactions.
- [ ] Custom categories.
- [ ] Subcategories.
- [ ] Tags.
- [ ] Payment accounts.
- [ ] Transaction list/search/filter.
- [ ] Monthly dashboard.

### Phase 3 — Friend expenses

- [ ] Friends.
- [ ] Split transactions.
- [ ] Equal split.
- [ ] Exact amount split.
- [ ] Percentage/share split.
- [ ] Friend balances.
- [ ] Settlements.
- [ ] Friend transaction history.

### Phase 4 — Gmail automation

- [ ] Gmail OAuth.
- [ ] Read-only integration.
- [ ] Email sender/template detection.
- [ ] Transaction extraction.
- [ ] Deduplication.
- [ ] Merchant rules.
- [ ] Auto-categorization.
- [ ] Review Inbox.
- [ ] Bulk approval.

### Phase 5 — Analytics and quality-of-life

- [ ] Category/subcategory limits.
- [ ] Analytics.
- [ ] Savings rate.
- [ ] JSON/CSV/Excel exports.
- [ ] Reminders.
- [ ] Recurring salary.
- [ ] Recurring transactions.

### Phase 6 — Deployment

- [ ] Cloudflare Pages frontend deployment.
- [ ] API deployment.
- [ ] Managed PostgreSQL.
- [ ] Cloudflare DNS/HTTPS.
- [ ] GitHub Actions CI.
- [ ] Production environment configuration.

---

## 18. MVP screens

- Login / Register
- Dashboard
- Transactions
- Add Transaction
- Review Inbox
- Categories
- Subcategories
- Tags
- Accounts
- Friends
- Friend Detail
- Settle Up
- Analytics
- Rules
- Import/Connections
- Settings

---

## 19. Verification checklist

### Transactions

- [ ] Income affects income total.
- [ ] Expense affects spending total.
- [ ] Investment remains separate from personal spending.
- [ ] Transfer does not affect income/expense totals.
- [ ] Refund behaves correctly.
- [ ] Filters produce correct totals.

### Categories

- [ ] User can create/edit/archive categories.
- [ ] User can create/edit/archive subcategories.
- [ ] Subcategory automatically identifies parent category.
- [ ] Historical transactions remain valid after category archive.

### Friends

- [ ] Equal split calculates correctly.
- [ ] Exact split calculates correctly.
- [ ] Percentage split calculates correctly.
- [ ] My personal share is reported correctly.
- [ ] Receivables/payables are correct.
- [ ] Settlement reduces balance and is not treated as income/expense.

### Gmail import

- [ ] OAuth uses minimum required access.
- [ ] Supported messages parse correctly.
- [ ] Duplicate emails do not create duplicate transactions.
- [ ] Categorization rules apply.
- [ ] Correcting a category can create/update a merchant rule.
- [ ] Pending imports appear in Review Inbox.
- [ ] Approval moves transaction into normal reporting.

### Dashboard

- [ ] Income total correct.
- [ ] Actual expense total correct.
- [ ] Investment total correct.
- [ ] Friend balance correct.
- [ ] Savings and savings rate correct.
- [ ] Pending review count correct.

---

## 20. Out of scope for the initial implementation

Keep the first version focused.

Not required initially:

- Kubernetes
- direct bank credential storage
- full banking/open-banking integration
- native mobile app
- complex AI assistant
- receipt OCR
- multi-currency accounting
- group-trip accounting beyond normal friend splits

These can be reconsidered only after the core app is reliable.
