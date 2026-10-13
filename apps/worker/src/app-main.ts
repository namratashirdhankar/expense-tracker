import app from './main';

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
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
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

async function transactionsForUser(env: Env, userId: string, reviewStatus?: string) {
  const txSql = `
    SELECT
      t.id, t.user_id, t.amount, t.currency, t.type, t.review_status,
      t.description, t.merchant, t.occurred_at, t.note,
      t.category_id, c.name AS category_name, c.icon AS category_icon,
      t.subcategory_id, s.name AS subcategory_name,
      t.account_id, a.name AS account_name, a.masked_id AS account_masked_id,
      im.confidence AS import_confidence, im.sender AS import_sender, im.subject AS import_subject
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN subcategories s ON s.id = t.subcategory_id
    LEFT JOIN accounts a ON a.id = t.account_id
    LEFT JOIN imported_messages im ON im.transaction_id = t.id
    WHERE t.user_id = ? ${reviewStatus ? 'AND t.review_status = ?' : ''}
    ORDER BY t.occurred_at DESC, t.created_at DESC
  `;
  const txStmt = env.DB.prepare(txSql);
  const txRows = reviewStatus
    ? (await txStmt.bind(userId, reviewStatus).all<Row>()).results
    : (await txStmt.bind(userId).all<Row>()).results;

  const splitSql = `
    SELECT ts.id, ts.transaction_id, ts.label, ts.amount, ts.is_user,
      ts.friend_id, f.name AS friend_name
    FROM transaction_splits ts
    JOIN transactions t ON t.id = ts.transaction_id
    LEFT JOIN friends f ON f.id = ts.friend_id
    WHERE t.user_id = ? ${reviewStatus ? 'AND t.review_status = ?' : ''}
    ORDER BY ts.id
  `;
  const splitStmt = env.DB.prepare(splitSql);
  const splitRows = reviewStatus
    ? (await splitStmt.bind(userId, reviewStatus).all<Row>()).results
    : (await splitStmt.bind(userId).all<Row>()).results;

  const splitMap = new Map<string, any[]>();
  for (const row of splitRows) {
    const list = splitMap.get(row.transaction_id) || [];
    list.push({
      id: row.id,
      label: row.label,
      amount: Number(row.amount),
      isUser: Boolean(row.is_user),
      friendId: row.friend_id || null,
      friend: row.friend_id ? { name: row.friend_name } : undefined,
    });
    splitMap.set(row.transaction_id, list);
  }

  return txRows.map(row => ({
    id: row.id,
    userId: row.user_id,
    amount: Number(row.amount),
    currency: row.currency,
    type: row.type,
    reviewStatus: row.review_status,
    description: row.description,
    merchant: row.merchant,
    occurredAt: row.occurred_at,
    note: row.note,
    category: row.category_id ? { id: row.category_id, name: row.category_name, icon: row.category_icon } : null,
    subcategory: row.subcategory_id ? { id: row.subcategory_id, name: row.subcategory_name } : null,
    account: row.account_id ? { id: row.account_id, name: row.account_name, maskedId: row.account_masked_id } : null,
    splits: splitMap.get(row.id) || [],
    ...(row.import_confidence ? { importedMessage: { confidence: row.import_confidence, sender: row.import_sender, subject: row.import_subject } } : {}),
  }));
}

async function dashboardForUser(env: Env, userId: string) {
  const summary = await env.DB.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN review_status = 'APPROVED' AND type = 'INCOME' THEN amount ELSE 0 END), 0) AS income,
      COALESCE(SUM(CASE WHEN review_status = 'APPROVED' AND type = 'EXPENSE' THEN amount ELSE 0 END), 0) AS direct_expenses,
      COALESCE(SUM(CASE WHEN review_status = 'APPROVED' AND type = 'INVESTMENT' THEN amount ELSE 0 END), 0) AS investments,
      COALESCE(SUM(CASE WHEN review_status = 'PENDING' THEN 1 ELSE 0 END), 0) AS pending
    FROM transactions
    WHERE user_id = ?
  `).bind(userId).first<Row>();

  const shared = await env.DB.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN ts.is_user = 1 THEN ts.amount ELSE 0 END), 0) AS my_expense,
      COALESCE(SUM(CASE WHEN ts.is_user = 0 THEN ts.amount ELSE 0 END), 0) AS receivable
    FROM transaction_splits ts
    JOIN transactions t ON t.id = ts.transaction_id
    WHERE t.user_id = ? AND t.review_status = 'APPROVED' AND t.type = 'FRIEND_EXPENSE'
  `).bind(userId).first<Row>();

  const income = Number(summary?.income || 0);
  const expenses = Number(summary?.direct_expenses || 0) + Number(shared?.my_expense || 0);
  const investments = Number(summary?.investments || 0);
  const receivable = Number(shared?.receivable || 0);
  const pending = Number(summary?.pending || 0);
  const storedLimit = await getLimit(env, userId);
  const budget = storedLimit ?? 80000;

  return {
    income,
    expenses,
    investments,
    saved: income - expenses - investments,
    receivable,
    payable: 0,
    pending,
    budget,
    budgetUsedPercent: budget > 0 ? Math.min(100, Math.round((expenses / budget) * 100)) : 0,
  };
}

async function validateReviewCategory(env: Env, userId: string, categoryId: string, subcategoryId?: string | null) {
  const category = await env.DB.prepare(`
    SELECT id FROM categories
    WHERE id = ? AND user_id = ? AND archived = 0
  `).bind(categoryId, userId).first<Row>();
  if (!category) return { error: json({ error: 'Category not found' }, 404) };

  if (subcategoryId) {
    const subcategory = await env.DB.prepare(`
      SELECT id FROM subcategories
      WHERE id = ? AND category_id = ?
    `).bind(subcategoryId, categoryId).first<Row>();
    if (!subcategory) return { error: json({ error: 'Subcategory does not belong to this category' }, 400) };
  }

  return { categoryId, subcategoryId: subcategoryId || null };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    const intercepted = path === '/dashboard'
      || path === '/transactions'
      || path === '/review'
      || path === '/settings/monthly-spending-limit'
      || /^\/review\/[^/]+\/approve$/.test(path)
      || /^\/review\/[^/]+\/category$/.test(path);

    if (!intercepted) return app.fetch(request, env);

    try {
      const userId = await userIdForRequest(request, env);
      if (!userId) return json({ error: 'Authentication required' }, 401);

      if (request.method === 'GET' && path === '/transactions') {
        return json(await transactionsForUser(env, userId));
      }

      if (request.method === 'GET' && path === '/review') {
        return json(await transactionsForUser(env, userId, 'PENDING'));
      }

      if (request.method === 'GET' && path === '/dashboard') {
        return json(await dashboardForUser(env, userId));
      }

      const categoryMatch = path.match(/^\/review\/([^/]+)\/category$/);
      if (request.method === 'PATCH' && categoryMatch) {
        const id = decodeURIComponent(categoryMatch[1]);
        const transaction = await env.DB.prepare(
          'SELECT id FROM transactions WHERE id = ? AND user_id = ?',
        ).bind(id, userId).first<Row>();
        if (!transaction) return json({ error: 'Transaction not found' }, 404);

        const body: any = await request.json().catch(() => ({}));
        const categoryId = String(body.categoryId || '');
        const subcategoryId = body.subcategoryId ? String(body.subcategoryId) : null;
        if (!categoryId) return json({ error: 'Choose a category' }, 400);

        const validated = await validateReviewCategory(env, userId, categoryId, subcategoryId);
        if ('error' in validated) return validated.error;

        await env.DB.prepare(`
          UPDATE transactions
          SET category_id = ?, subcategory_id = ?, updated_at = ?
          WHERE id = ? AND user_id = ?
        `).bind(categoryId, validated.subcategoryId, new Date().toISOString(), id, userId).run();

        return json({ ok: true, id, categoryId, subcategoryId: validated.subcategoryId });
      }

      const approveMatch = path.match(/^\/review\/([^/]+)\/approve$/);
      if (request.method === 'PATCH' && approveMatch) {
        const id = decodeURIComponent(approveMatch[1]);
        const existing = await env.DB.prepare(
          'SELECT id, review_status, category_id, subcategory_id FROM transactions WHERE id = ? AND user_id = ?',
        ).bind(id, userId).first<Row>();
        if (!existing) return json({ error: 'Transaction not found' }, 404);

        const body: any = await request.json().catch(() => ({}));
        const hasCategoryUpdate = Object.prototype.hasOwnProperty.call(body, 'categoryId') || Object.prototype.hasOwnProperty.call(body, 'subcategoryId');

        if (hasCategoryUpdate) {
          const categoryId = body.categoryId ? String(body.categoryId) : '';
          const subcategoryId = body.subcategoryId ? String(body.subcategoryId) : null;
          if (!categoryId) return json({ error: 'Choose a category before approving' }, 400);

          const validated = await validateReviewCategory(env, userId, categoryId, subcategoryId);
          if ('error' in validated) return validated.error;

          await env.DB.prepare(`
            UPDATE transactions
            SET review_status = 'APPROVED', category_id = ?, subcategory_id = ?, updated_at = ?
            WHERE id = ? AND user_id = ?
          `).bind(categoryId, validated.subcategoryId, new Date().toISOString(), id, userId).run();
          return json({ ok: true, id, reviewStatus: 'APPROVED', categoryId, subcategoryId: validated.subcategoryId });
        }

        if (existing.review_status !== 'APPROVED') {
          await env.DB.prepare(`
            UPDATE transactions SET review_status = 'APPROVED', updated_at = ?
            WHERE id = ? AND user_id = ?
          `).bind(new Date().toISOString(), id, userId).run();
        }
        return json({ ok: true, id, reviewStatus: 'APPROVED', categoryId: existing.category_id || null, subcategoryId: existing.subcategory_id || null });
      }

      if (path === '/settings/monthly-spending-limit') {
        if (request.method === 'GET') {
          return json({ monthlySpendingLimit: await getLimit(env, userId) });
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
            DO UPDATE SET monthly_spending_limit = excluded.monthly_spending_limit,
              updated_at = excluded.updated_at
          `).bind(userId, limit, new Date().toISOString()).run();
          return json({ monthlySpendingLimit: limit });
        }
        return json({ error: 'Method not allowed' }, 405);
      }

      return app.fetch(request, env);
    } catch (error) {
      console.error('ExpensePilot app route failed', error);
      return json({ error: error instanceof Error ? error.message : 'Unexpected error' }, 500);
    }
  },
};
