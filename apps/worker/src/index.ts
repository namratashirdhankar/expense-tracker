interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

type Row = Record<string, any>;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8' },
});

async function demoUser(env: Env) {
  const user = await env.DB.prepare('SELECT id, name, email FROM users WHERE email = ?').bind('demo@expensepilot.app').first<Row>();
  if (!user) throw new Error('Demo user is missing. Apply D1 migrations first.');
  return user;
}

async function categoriesForUser(env: Env, userId: string) {
  const categories = (await env.DB.prepare('SELECT id, name, icon, kind, monthly_limit AS monthlyLimit FROM categories WHERE user_id = ? AND archived = 0 ORDER BY name').bind(userId).all<Row>()).results;
  for (const category of categories) {
    category.subcategories = (await env.DB.prepare('SELECT id, name, monthly_limit AS monthlyLimit FROM subcategories WHERE category_id = ? ORDER BY name').bind(category.id).all<Row>()).results;
  }
  return categories;
}

async function friendsForUser(env: Env, userId: string) {
  return (await env.DB.prepare(`
    SELECT f.id, f.name, f.email, f.avatar_seed AS avatarSeed,
      COALESCE(SUM(CASE WHEN ts.is_user = 0 AND t.type = 'FRIEND_EXPENSE' THEN ts.amount ELSE 0 END), 0) AS owed
    FROM friends f
    LEFT JOIN transaction_splits ts ON ts.friend_id = f.id
    LEFT JOIN transactions t ON t.id = ts.transaction_id
    WHERE f.user_id = ?
    GROUP BY f.id
    ORDER BY f.name
  `).bind(userId).all<Row>()).results;
}

async function transactionById(env: Env, id: string) {
  const tx = await env.DB.prepare(`
    SELECT t.*, c.name AS category_name, c.icon AS category_icon,
      s.name AS subcategory_name, a.name AS account_name, a.masked_id AS account_masked_id
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN subcategories s ON s.id = t.subcategory_id
    LEFT JOIN accounts a ON a.id = t.account_id
    WHERE t.id = ?
  `).bind(id).first<Row>();
  if (!tx) return null;
  const splits = (await env.DB.prepare(`
    SELECT ts.id, ts.label, ts.amount, ts.is_user AS isUser, ts.friend_id AS friendId, f.name AS friendName
    FROM transaction_splits ts LEFT JOIN friends f ON f.id = ts.friend_id
    WHERE ts.transaction_id = ? ORDER BY ts.id
  `).bind(id).all<Row>()).results.map((s) => ({
    id: s.id,
    label: s.label,
    amount: Number(s.amount),
    isUser: Boolean(s.isUser),
    friendId: s.friendId,
    friend: s.friendId ? { name: s.friendName } : undefined,
  }));
  return {
    id: tx.id,
    userId: tx.user_id,
    amount: Number(tx.amount),
    currency: tx.currency,
    type: tx.type,
    reviewStatus: tx.review_status,
    description: tx.description,
    merchant: tx.merchant,
    occurredAt: tx.occurred_at,
    note: tx.note,
    category: tx.category_id ? { id: tx.category_id, name: tx.category_name, icon: tx.category_icon } : null,
    subcategory: tx.subcategory_id ? { id: tx.subcategory_id, name: tx.subcategory_name } : null,
    account: tx.account_id ? { id: tx.account_id, name: tx.account_name, maskedId: tx.account_masked_id } : null,
    splits,
  };
}

async function allTransactions(env: Env, userId: string) {
  const ids = (await env.DB.prepare('SELECT id FROM transactions WHERE user_id = ? ORDER BY occurred_at DESC, created_at DESC').bind(userId).all<Row>()).results;
  return Promise.all(ids.map((row) => transactionById(env, row.id)));
}

async function handleApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const user = path === '/health' ? null : await demoUser(env);

  if (request.method === 'GET' && path === '/health') return json({ ok: true, runtime: 'cloudflare-worker', database: 'd1' });

  if (request.method === 'GET' && path === '/bootstrap') {
    const [categories, accounts, friends] = await Promise.all([
      categoriesForUser(env, user!.id),
      env.DB.prepare('SELECT id, name, type, provider, masked_id AS maskedId FROM accounts WHERE user_id = ? AND active = 1 ORDER BY name').bind(user!.id).all<Row>().then(r => r.results),
      friendsForUser(env, user!.id),
    ]);
    return json({ user, categories, accounts, friends });
  }

  if (request.method === 'GET' && path === '/dashboard') {
    const transactions = await allTransactions(env, user!.id);
    let income = 0, expenses = 0, investments = 0, receivable = 0;
    for (const tx of transactions.filter(Boolean) as any[]) {
      if (tx.reviewStatus !== 'APPROVED') continue;
      if (tx.type === 'INCOME') income += tx.amount;
      if (tx.type === 'INVESTMENT') investments += tx.amount;
      if (tx.type === 'EXPENSE') expenses += tx.amount;
      if (tx.type === 'FRIEND_EXPENSE') {
        const mySplit = tx.splits.find((split: any) => split.isUser);
        expenses += mySplit ? Number(mySplit.amount) : tx.amount;
        receivable += tx.splits.filter((split: any) => !split.isUser).reduce((sum: number, split: any) => sum + Number(split.amount), 0);
      }
    }
    const pending = Number((await env.DB.prepare("SELECT COUNT(*) AS count FROM transactions WHERE user_id = ? AND review_status = 'PENDING'").bind(user!.id).first<Row>())?.count || 0);
    const budget = 80000;
    return json({ income, expenses, investments, saved: income - expenses - investments, receivable, payable: 0, pending, budget, budgetUsedPercent: Math.min(100, Math.round((expenses / budget) * 100)), recent: transactions.slice(0, 6) });
  }

  if (request.method === 'GET' && path === '/review') {
    const rows = (await env.DB.prepare(`
      SELECT t.id FROM transactions t WHERE t.user_id = ? AND t.review_status = 'PENDING' ORDER BY t.occurred_at DESC
    `).bind(user!.id).all<Row>()).results;
    const items = [];
    for (const row of rows) {
      const tx: any = await transactionById(env, row.id);
      const imported = await env.DB.prepare('SELECT confidence, sender, subject FROM imported_messages WHERE transaction_id = ?').bind(row.id).first<Row>();
      items.push({ ...tx, importedMessage: imported || undefined });
    }
    return json(items);
  }

  const approveMatch = path.match(/^\/review\/([^/]+)\/approve$/);
  if (request.method === 'PATCH' && approveMatch) {
    const result = await env.DB.prepare("UPDATE transactions SET review_status = 'APPROVED', updated_at = ? WHERE id = ? AND user_id = ?").bind(new Date().toISOString(), approveMatch[1], user!.id).run();
    if (!result.meta.changes) return json({ error: 'Transaction not found' }, 404);
    return json({ ok: true });
  }

  if (request.method === 'GET' && path === '/transactions') return json(await allTransactions(env, user!.id));

  if (request.method === 'POST' && path === '/transactions') {
    const body: any = await request.json();
    const id = crypto.randomUUID();
    const type = Array.isArray(body.split) && body.split.length ? 'FRIEND_EXPENSE' : (body.type || 'EXPENSE');
    const now = new Date().toISOString();
    await env.DB.prepare(`
      INSERT INTO transactions (id, user_id, amount, currency, type, review_status, description, merchant, occurred_at, category_id, subcategory_id, account_id, note, created_at, updated_at)
      VALUES (?, ?, ?, 'INR', ?, 'APPROVED', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(id, user!.id, Number(body.amount), type, body.description || 'Transaction', body.merchant || null, body.occurredAt || now, body.categoryId || null, body.subcategoryId || null, body.accountId || null, body.note || null, now, now).run();
    if (Array.isArray(body.split)) {
      for (const split of body.split) {
        await env.DB.prepare('INSERT INTO transaction_splits (id, transaction_id, friend_id, label, amount, is_user) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(crypto.randomUUID(), id, split.friendId || null, split.label, Number(split.amount), split.isUser ? 1 : 0).run();
      }
    }
    return json(await transactionById(env, id), 201);
  }

  if (request.method === 'GET' && path === '/categories') return json(await categoriesForUser(env, user!.id));

  if (request.method === 'POST' && path === '/categories') {
    const body: any = await request.json();
    const name = String(body.name || '').trim();
    if (!name) return json({ error: 'Category name is required' }, 400);
    const existing = await env.DB.prepare('SELECT id FROM categories WHERE user_id = ? AND lower(name) = lower(?)').bind(user!.id, name).first<Row>();
    if (existing) return json({ error: 'Category already exists' }, 409);
    const id = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO categories (id, user_id, name, icon, kind, monthly_limit, archived) VALUES (?, ?, ?, ?, ?, ?, 0)')
      .bind(id, user!.id, name, body.icon || '✨', body.kind || 'expense', body.monthlyLimit ? Number(body.monthlyLimit) : null).run();
    if (body.subcategory) {
      await env.DB.prepare('INSERT INTO subcategories (id, category_id, name, monthly_limit) VALUES (?, ?, ?, NULL)').bind(crypto.randomUUID(), id, String(body.subcategory)).run();
    }
    const categories = await categoriesForUser(env, user!.id);
    return json(categories.find(c => c.id === id), 201);
  }

  if (request.method === 'GET' && path === '/friends') return json(await friendsForUser(env, user!.id));

  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname === '/health' || url.pathname === '/bootstrap' || url.pathname === '/dashboard' || url.pathname === '/review' || url.pathname === '/transactions' || url.pathname === '/categories' || url.pathname === '/friends' || url.pathname.startsWith('/review/')) {
        return await handleApi(request, env);
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error(error);
      return json({ error: error instanceof Error ? error.message : 'Unexpected error' }, 500);
    }
  },
};
