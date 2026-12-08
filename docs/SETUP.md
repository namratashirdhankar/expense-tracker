# ExpensePilot — Cloudflare setup and the assistant

This covers local development of the Cloudflare Worker + D1 app (`apps/worker`, `apps/web`) and the three ways the
in-app assistant ("Ask AI") can run. For deploying to Cloudflare see [`cloudflare-deploy.md`](cloudflare-deploy.md).

## Run locally

```bash
npm install
cp .dev.vars.example .dev.vars      # fill in Google sign-in values; leave the assistant values empty for now
npm run dev:cloudflare              # builds the web app, applies D1 migrations locally, starts `wrangler dev` on :8787
```

`.dev.vars` is private and git-ignored. Every variable is listed in [`.dev.vars.example`](../.dev.vars.example):

| Variable | Needed for | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` | Sign-in and Gmail sync | Required |
| `AGENT_PLATFORM_URL` | Shared agent platform | Base URL only, e.g. `http://127.0.0.1:3001` (no `/expensepilot/chat`) |
| `AGENT_SHARED_SECRET` | Shared agent platform | Random, at least 32 characters, identical in both repositories |
| `OPENAI_API_KEY` | Legacy built-in AI assistant | Optional. Only used when `AGENT_PLATFORM_URL` is not set |

Tests and checks:

```bash
npm run test:worker               # Worker unit + route tests (in-memory SQLite with all migrations)
npm --workspace apps/web run test # web component tests (jsdom)
npm run build:web
npm run check:worker              # wrangler deploy --dry-run
```

### Migration note: tags (0013) and the old `0009_tags.sql`

An early version of tags (`0009_tags.sql`, only on the unmerged `feat/tags` branch, never on `main` or production)
created `transaction_tags` **without** a `user_id` column. Migration `0013_tags.sql` uses `CREATE TABLE IF NOT EXISTS`,
so on a database that once applied that branch it would keep the old table, and its `CREATE INDEX … (user_id)` fails.
If you ever ran `feat/tags` against a local D1, check before applying migrations:

```bash
npx wrangler d1 execute DB --local --config wrangler.jsonc --command "SELECT name FROM d1_migrations; PRAGMA table_info(transaction_tags);"
```

If `0009_tags.sql` is listed or `transaction_tags` has no `user_id`, drop the old tables (local test data only) and
re-apply: `DROP TABLE transaction_tags; DROP TABLE tags; DELETE FROM d1_migrations WHERE name = '0009_tags.sql';`, then
`npm --workspace apps/worker run db:migrate:local`.

## Assistant modes

The Worker picks the mode from its configuration (`GET /agent/status`); the browser never sees a key or secret.

### 1. Basic mode — no keys at all (default)

Leave `AGENT_PLATFORM_URL`, `AGENT_SHARED_SECRET` and `OPENAI_API_KEY` empty. The chat header shows **Basic mode**
and a deterministic parser (no LLM) handles:

- adding an expense such as `₹420 at Swiggy for dinner` — always shown as a draft you confirm before it is saved;
- spending questions such as `How much did I spend last month?` — answered from server-computed totals.

Everything else in the app — budgets and alerts, recurring payment detection, Insights, settlements, export — is
plain server code and never needs a model key.

### 2. Shared agent platform (recommended for AI chat)

The conversational assistant (find, edit or delete transactions, spending questions in natural language) runs in the
separate shared agent platform repository, which also owns the model keys.

1. Generate one secret, e.g. `openssl rand -base64 48`.
2. In ExpensePilot's `.dev.vars` (or `npx wrangler secret put …` in production):
   ```env
   AGENT_PLATFORM_URL=http://127.0.0.1:3001
   AGENT_SHARED_SECRET=<the secret>
   ```
3. In the agent platform's `.env` (see its `docs/SETUP.md`, section "ExpensePilot shared agent"):
   ```env
   EXPENSEPILOT_API_URL=http://127.0.0.1:8787/agent/tools/      # or http://host.docker.internal:8787/agent/tools/ from Docker
   AGENT_SHARED_SECRET=<the same secret>
   ```
   The platform chooses the model with its own `AI_PROVIDER` / `GEMINI_API_KEY` / `OPENAI_API_KEY` settings.
4. Start both. The chat header shows **Assistant online** once `GET <AGENT_PLATFORM_URL>/expensepilot/health` answers.

How it fits together: the Worker authenticates the browser session and proxies chat to the platform with a signed,
five-minute HS256 token (`iss=expensepilot`, `aud=expensepilot-agent`, `sub=<user id>`). The platform calls back only
into ExpensePilot's fixed `/agent/tools/` API with that token, so every read and write stays scoped to the signed-in
user. Every edit, delete or new transaction proposed by the agent is shown as a card and runs only after you approve it.

If the platform is configured but unreachable, or its model is unavailable, the chat falls back to basic mode instead
of failing. If only one of `AGENT_PLATFORM_URL` / `AGENT_SHARED_SECRET` is set, the assistant reports that the shared
agent is not configured — set both or neither.

### 3. Legacy built-in assistant (optional)

With `AGENT_PLATFORM_URL` empty and `OPENAI_API_KEY` set, the Worker calls OpenAI directly for intent extraction
(`OPENAI_MODEL`, default `gpt-4o-mini`). This is kept for compatibility; prefer the shared platform.
