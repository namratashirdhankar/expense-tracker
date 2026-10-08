# Deploy ExpensePilot frontend to Cloudflare Pages

ExpensePilot currently uses:

- React/Vite frontend -> Cloudflare Pages
- NestJS API -> standard Node.js host
- PostgreSQL -> managed PostgreSQL

The NestJS API is not being deployed to Cloudflare Workers in the current architecture. The frontend needs a public HTTPS API URL before it can be used outside your laptop.

## Recommended Cloudflare Pages setup

In Cloudflare Dashboard:

1. Open **Workers & Pages**.
2. Choose **Create application -> Pages -> Import an existing Git repository**.
3. Select `namratashirdhankar/expense-tracker`.
4. Configure:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | leave blank / repository root |
| Build command | `npm --workspace apps/web run build` |
| Build output directory | `apps/web/dist` |
| Node.js version | `22` |

5. Add the production environment variable:

```text
VITE_API_URL=https://YOUR-PUBLIC-API-DOMAIN
```

6. Deploy.

Cloudflare will publish the frontend on an `*.pages.dev` domain and redeploy when `main` changes.

## Deploy from your terminal with Wrangler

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
