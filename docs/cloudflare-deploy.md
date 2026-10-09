# Deploy ExpensePilot fully on Cloudflare

ExpensePilot now has a Cloudflare-native production path:

- React/Vite frontend -> Worker static assets
- API -> Cloudflare Worker
- Database -> Cloudflare D1
- CI/CD -> GitHub Actions + Wrangler

The older NestJS/PostgreSQL code remains in the repository for reference/local compatibility, but the production deployment no longer requires an external Node.js host or PostgreSQL service.

## Production architecture

```text
Browser
  -> Cloudflare Worker
       -> static React assets
       -> API routes
       -> D1 database
```

The frontend and API share the same origin in production, so `VITE_API_URL` is not required for the Cloudflare deployment.

## Required GitHub secrets

Open:

**GitHub repository -> Settings -> Secrets and variables -> Actions**

Add:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

No database URL is required. Wrangler provisions/binds D1 and the pipeline applies the SQL migrations.

## Automatic deployment pipeline

For pull requests and pushes, GitHub Actions:

1. installs dependencies
2. runs frontend interaction tests
3. builds the React frontend for a same-origin API
4. validates the Worker bundle
5. creates/applies a local D1 database
6. starts the complete Worker app locally
7. runs API smoke tests against D1
8. verifies the Worker serves the frontend
9. runs Chromium end-to-end tests

For a successful push to `main`, it additionally:

1. builds the production frontend
2. deploys the Worker and static assets with Wrangler
3. automatically provisions the D1 binding when needed
4. applies remote D1 migrations

## Local Cloudflare development

```bash
npm install
npm run dev:cloudflare
```

The app is served by Wrangler, normally at `http://localhost:8787`.

The local D1 database is stored by Wrangler and is separate from production D1.

## Manual production deployment

After authenticating Wrangler:

```bash
npx wrangler login
npm install
npm run deploy:cloudflare
```

The deployment configuration is in `wrangler.jsonc`.

## D1 schema

D1 migrations live under:

```text
apps/worker/migrations/
```

The first migration creates users, categories, subcategories, accounts, friends, transactions, transaction splits and imported-message tables and inserts the initial demo data.

Future schema changes should be added as additional numbered D1 migrations instead of editing an already-applied migration.
