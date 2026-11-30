# Expense assistant

The web assistant is implemented by the Cloudflare Worker (`apps/worker/src/agent.ts`). It uses the signed-in Google session and calls OpenAI from the server. In the web app it opens from the 💬 **Ask AI** button in the header (the bottom navigation keeps Home, Transactions, Review, the add button, Friends and Categories).

## Deploying

1. Set the Worker secret once (it is never stored in the repo or in `VITE_` variables):

   ```sh
   npx wrangler secret put OPENAI_API_KEY
   ```

2. Merge to `main`. The `deploy-cloudflare` job in `.github/workflows/ci.yml` builds the frontend, applies the D1 migrations (including `0006_agent.sql` and `0007_agent_retention.sql`) with `wrangler d1 migrations apply DB --remote`, and deploys the Worker together with its Cron Trigger. No manual migration step is needed. For a manual deploy, run `npm run deploy:cloudflare`.

Until the secret is set, the assistant replies with "The AI agent is not configured" (HTTP 503) and nothing is sent to OpenAI; the CI end-to-end tests rely on this.

Optionally set `OPENAI_MODEL` as a Worker variable; the default is `gpt-4o-mini`. Never put the API key in `VITE_` variables or commit it. OpenAI usage can incur charges. Messages and the names and IDs of the user's expense categories are sent to OpenAI; avoid sensitive personal details. No transaction history is sent to the model.

For local development, put `OPENAI_API_KEY=...` in an untracked `.dev.vars` file, apply local migrations with `npm run db:d1:local`, and run `npm run dev:cloudflare`. The assistant requires the normal authenticated Worker session and a same-origin web client; it is not implemented in the separate Nest API or mobile app.

The model proposes an expense or a date range; the Worker validates fields and computes summaries directly from approved, user-owned records. Expenses are stored only after the user confirms the displayed draft. Drafts expire after 30 minutes, and confirmation is idempotent. Proposal and confirmation events are stored in `agent_audit`; drafts are stored in `agent_drafts`. See "Data retention" below for how long these records are kept. Expenses are recorded at the time the draft is created; other expense dates are not supported. Summaries use UTC dates and include the user's share of split expenses. The assistant does not edit or delete records, and it does not retain conversational context between messages.

## Data retention

A Cloudflare Cron Trigger (`"triggers": {"crons": ["17 3 * * *"]}` in `wrangler.jsonc`, daily at 03:17 UTC) calls the `scheduled` handler in `apps/worker/src/app-main.ts`, which runs `cleanupAgentData` from `agent.ts`:

- `agent_drafts` older than **1 day** are deleted (drafts can only be confirmed for 30 minutes anyway).
- `agent_audit` rows older than **90 days** are deleted.

Confirmed expenses live in `transactions` and are never touched by this job. Because a confirmed transaction's ID equals its draft ID, retrying a confirmation after the draft was cleaned up still reports the expense as saved instead of creating a duplicate.

Migration `0006_agent.sql` declared `agent_audit.draft_id REFERENCES agent_drafts(id)`. D1 enforces foreign keys, so deleting a one-day-old draft that still had audit rows (kept for 90 days) would fail. Migration `0007_agent_retention.sql` recreates `agent_audit` without that foreign key (the `draft_id` value is kept as a plain identifier) and adds `created_at` indexes for the cleanup queries. `apps/worker/src/agent-retention.test.ts` applies all migrations to SQLite with foreign keys on and checks the cleanup.

To run the job locally against your local D1 database:

```sh
npx wrangler dev --test-scheduled
curl "http://127.0.0.1:8787/__scheduled?cron=17+3+*+*+*"
```

