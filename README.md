# ExpensePilot

A mobile-first personal finance tracker inspired by the useful parts of Fold and Splitwise.

## Current MVP

- Eye-catching mobile-first dashboard
- Salary/income and personal expense totals
- Custom categories and subcategories
- Transaction review inbox for future Gmail imports
- Add expense flow
- Split expenses with friends
- Friend balances
- PostgreSQL + Prisma data model
- NestJS REST API
- React + TypeScript + Vite frontend
- Docker Compose for local PostgreSQL
- GitHub Actions build verification

> Gmail OAuth itself is intentionally not enabled yet. The Review Inbox is implemented and seeded with demo imported transactions so the end-to-end product flow can be tested before credentials are added.

## Run locally

### 1. Install dependencies

```bash
npm install
```

### 2. Start PostgreSQL

```bash
docker compose up -d
```

### 3. Configure environment

```bash
cp .env.example .env
export DATABASE_URL="postgresql://expensepilot:expensepilot@localhost:5432/expensepilot?schema=public"
```

For the frontend:

```bash
export VITE_API_URL="http://localhost:4000"
```

### 4. Create schema and seed demo data

```bash
npm run db:push
npm run db:seed
```

### 5. Start API

```bash
npm run dev:api
```

### 6. Start web app

In another terminal:

```bash
npm run dev:web
```

Open http://localhost:5173.

## Demo data

The seed creates:

- demo user: Namrata
- October salary
- Food / Shopping / Travel / Bills / Investment categories
- HDFC Diners payment source
- Shashank, Om, Rahul and Priya as friends
- a shared dinner transaction
- several pending imported transactions for the Review Inbox

## Architecture

```text
React / Vite
    |
NestJS API
    |
Prisma
    |
PostgreSQL
```

Cloudflare is planned for the frontend/DNS layer. Kubernetes is not part of this project.

See [PLAN.md](./PLAN.md) for the complete roadmap.
