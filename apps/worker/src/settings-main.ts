import app from './safe-main';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
}

type Row = Record<string, any>;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function cookieValue(request: Request, name: string) {
  const cookie = request.headers.get('cookie') || '';
  for (const part of cookie.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return null;
}

async function userIdForRequest(request: Request, env: Env) {
  const sessionId = cookieValue(request, 'ep_session');
  if (!sessionId) return null;
  const row = await env.DB.prepare(`
    SELECT user_id FROM sessions
    WHERE id = ? AND expires_at > ?
  `).bind(sessionId, new Date().toISOString()).first<Row>();
  return row?.user_id as string | undefined || null;
}

async function getLimit(env: Env, userId: string) {
  const row = await env.DB.prepare(
    'SELECT monthly_spending_limit AS monthlySpendingLimit FROM user_settings WHERE user_id = ?',
  ).bind(userId).first<Row>();
  return row?.monthlySpendingLimit == null ? null : Number(row.monthlySpendingLimit);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/settings/monthly-spending-limit') {
      const userId = await userIdForRequest(request, env);
      if (!userId) return json({ error: 'Authentication required' }, 401);

      if (request.method === 'GET') {
        const monthlySpendingLimit = await getLimit(env, userId);
        return json({ monthlySpendingLimit });
      }

      if (request.method === 'PATCH') {
        const body: any = await request.json().catch(() => ({}));
        const limit = Number(body.monthlySpendingLimit);
        if (!Number.isFinite(limit) || limit <= 0 || limit > 1000000000) {
          return json({ error: 'Enter a valid monthly spending limit.' }, 400);
        }
        await env.DB.prepare(`
          INSERT INTO user_settings (user_id, monthly_spending_limit, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(user_id)
          DO UPDATE SET monthly_spending_limit = excluded.monthly_spending_limit, updated_at = excluded.updated_at
        `).bind(userId, limit, new Date().toISOString()).run();
        return json({ monthlySpendingLimit: limit });
      }

      return json({ error: 'Method not allowed' }, 405);
    }

    if (request.method === 'GET' && url.pathname === '/dashboard') {
      const response = await app.fetch(request, env);
      if (!response.ok) return response;
      const userId = await userIdForRequest(request, env);
      if (!userId) return response;

      const data: any = await response.json();
      const storedLimit = await getLimit(env, userId);
      const budget = storedLimit ?? Number(data.budget || 80000);
      const expenses = Number(data.expenses || 0);
      return json({
        ...data,
        budget,
        budgetUsedPercent: budget > 0 ? Math.min(100, Math.round((expenses / budget) * 100)) : 0,
      });
    }

    return app.fetch(request, env);
  },
};
