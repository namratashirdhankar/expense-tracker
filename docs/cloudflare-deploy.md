# Deploy ExpensePilot frontend to Cloudflare Pages

ExpensePilot currently uses:

- React/Vite frontend -> Cloudflare Pages
- NestJS API -> standard Node.js host
- PostgreSQL -> managed PostgreSQL

The NestJS API is not being deployed to Cloudflare Workers in the current architecture. The frontend needs a public HTTPS API URL before it can be used outside your laptop.

## Automatic deployment pipeline

The main GitHub Actions workflow now handles deployment automatically.

Pipeline:

```text
Pull request
  -> frontend interaction tests
  -> backend + frontend build
  -> PostgreSQL schema + seed
  -> API smoke tests
  -> Chromium end-to-end tests

Push/merge to main
  -> run the same full test suite
  -> only if all tests pass
  -> build frontend with production VITE_API_URL
  -> deploy apps/web/dist to Cloudflare Pages
```

The Cloudflare deploy job never runs for pull requests. It runs only after a successful `main` build.

### Required GitHub repository secrets

Open:

**GitHub repository -> Settings -> Secrets and variables -> Actions -> New repository secret**

Add these three secrets:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Cloudflare API token with permission to deploy Pages |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare account ID |
| `VITE_API_URL` | Public HTTPS URL of the deployed NestJS API |

The workflow intentionally fails with a clear message when any of these values is missing instead of deploying a broken frontend.

## One-time Cloudflare Pages project setup

Create a Pages project named `expensepilot` once before the first pipeline deployment.

Using Wrangler:

```bash
npx wrangler login
npx wrangler pages project create expensepilot --production-branch main
```

After the project exists, GitHub Actions deploys to it automatically with:

```text
pages deploy apps/web/dist --project-name=expensepilot --branch=main
```

Do not also enable Cloudflare's Git-based automatic production deployment for the same project unless you intentionally want two independent deployment mechanisms. The GitHub Actions pipeline is the deployment source of truth.

## Manual deployment fallback

After logging in to Cloudflare:

```bash
npx wrangler login
```

Set the API URL before building:

```bash
export VITE_API_URL="https://YOUR-PUBLIC-API-DOMAIN"
```

Then deploy:

```bash
npm run deploy:web:cloudflare
```

The script builds `apps/web` and uploads `apps/web/dist` to the Cloudflare Pages project named `expensepilot`.

## Backend requirement

Do not set `VITE_API_URL` to `http://localhost:4000` for the deployed site. Browsers visiting Cloudflare cannot reach the API running on your laptop.

Deploy the NestJS API to a public Node.js service and use a managed PostgreSQL database. Then configure the API with:

```text
DATABASE_URL=postgresql://...
PORT=<provider supplied port>
WEB_ORIGIN=https://YOUR-PAGES-DOMAIN.pages.dev
```

You can also use a custom domain on Cloudflare and set `WEB_ORIGIN` to that domain.

## Fully Cloudflare-native option

A future version can move the API to Cloudflare Workers, but that requires refactoring the current NestJS/Prisma Node runtime. Do this as a separate migration rather than forcing the existing API into Workers.
