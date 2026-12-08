// User-facing account features that are not part of the chat/agent integration:
// - Friend settlements: record a full or partial "settle up" against a friend balance, list and undo them.
// - Full data export (JSON) and account deletion (with an explicit confirmation).
// - Category budgets: per-category monthly limit, this month's spend and an over-budget status.
import { istMonth, istMonthSql } from './ist';
type Row = Record<string, any>;

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
});

const round2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * Net balance with a friend, as a SQL expression over the alias `f` (friends). Positive: the friend owes the user.
 * Approved split expenses the user paid (friend shares) minus the user's share of ones the friend paid,
 * adjusted by settlements ('received' lowers what the friend owes, 'paid' lowers what the user owes).
 */
export const friendBalanceSql = `(
  COALESCE((
    SELECT SUM(ts.amount)
    FROM transaction_splits ts
    JOIN transactions t ON t.id = ts.transaction_id
    WHERE ts.friend_id = f.id
      AND t.user_id = f.user_id
      AND t.review_status = 'APPROVED'
      AND t.type = 'FRIEND_EXPENSE'
      AND t.paid_by_friend_id IS NULL
  ), 0) - COALESCE((
    SELECT SUM(us.amount)
    FROM transactions t
    JOIN transaction_splits us ON us.transaction_id = t.id AND us.is_user = 1
    WHERE t.user_id = f.user_id
      AND t.review_status = 'APPROVED'
      AND t.type = 'FRIEND_EXPENSE'
      AND t.paid_by_friend_id = f.id
  ), 0) + COALESCE((
    SELECT SUM(CASE WHEN fs.direction = 'paid' THEN fs.amount ELSE -fs.amount END)
    FROM friend_settlements fs
    WHERE fs.friend_id = f.id AND fs.user_id = f.user_id
  ), 0)
)`;

export async function friendWithBalance(db: D1Database, userId: string, friendId: string) {
  const row = await db.prepare(`SELECT f.id, f.name, ${friendBalanceSql} AS balance FROM friends f WHERE f.id = ? AND f.user_id = ?`)
    .bind(friendId, userId).first<Row>();
  return row ? { id: String(row.id), name: String(row.name), balance: round2(row.balance) } : null;
}

async function settlementsFor(db: D1Database, userId: string, friendId: string) {
  const rows = (await db.prepare(`
    SELECT id, amount, direction, note, settled_at AS settledAt, created_at AS createdAt
    FROM friend_settlements WHERE user_id = ? AND friend_id = ?
    ORDER BY settled_at DESC, created_at DESC
  `).bind(userId, friendId).all<Row>()).results;
  return rows.map(row => ({ id: row.id, amount: Number(row.amount), direction: row.direction, note: row.note || null, settledAt: row.settledAt, createdAt: row.createdAt }));
}

/** Records a settlement against the current balance. Partial amounts are allowed; overpaying is not. */
export async function recordSettlement(db: D1Database, userId: string, friendId: string, input: { amount?: unknown; note?: unknown; settledAt?: unknown }) {
  const friend = await friendWithBalance(db, userId, friendId);
  if (!friend) return { status: 404, error: 'Friend not found.' } as const;
  const outstanding = Math.abs(friend.balance);
  if (outstanding < 0.01) return { status: 400, error: `There is nothing to settle with ${friend.name}.` } as const;
  const amount = input.amount == null || input.amount === '' ? outstanding : round2(Number(input.amount));
  if (!Number.isFinite(amount) || amount <= 0) return { status: 400, error: 'Enter a settlement amount greater than zero.' } as const;
  if (amount > outstanding + 0.005) return { status: 400, error: `The amount can't be more than the outstanding ${outstanding.toFixed(2)}.` } as const;
  const note = input.note == null ? null : String(input.note).trim().slice(0, 200) || null;
  const now = new Date().toISOString();
  let settledAt = now;
  if (input.settledAt) {
    const parsed = new Date(String(input.settledAt));
    if (Number.isNaN(parsed.getTime())) return { status: 400, error: 'Enter a valid settlement date.' } as const;
    settledAt = parsed.toISOString();
  }
  const settlement = {
    id: crypto.randomUUID(), amount, direction: friend.balance > 0 ? 'received' : 'paid', note, settledAt, createdAt: now,
  };
  // The outstanding check is repeated inside the INSERT so two concurrent submissions (a double click, two tabs)
  // cannot both settle the same balance: the second sees the first's row and inserts nothing. RETURNING (not
  // meta.changes, which D1 inflates with trigger writes) tells us whether this request's row was written.
  const inserted = await db.prepare(`
    INSERT INTO friend_settlements (id, user_id, friend_id, amount, direction, note, settled_at, created_at)
    SELECT ?1, ?2, f.id, ?4, ?5, ?6, ?7, ?8 FROM friends f
    WHERE f.id = ?3 AND f.user_id = ?2
      AND (CASE WHEN ?5 = 'received' THEN 1 ELSE -1 END) * ${friendBalanceSql} >= ?4 - 0.005
    RETURNING id
  `).bind(settlement.id, userId, friendId, amount, settlement.direction, note, settledAt, now).first<Row>();
  if (!inserted) return { status: 409, error: `This balance with ${friend.name} has already been settled or changed. Refresh and try again.` } as const;
  const after = await friendWithBalance(db, userId, friendId);
  return { status: 201, settlement, balance: after!.balance } as const;
}

// ---------------------------------------------------------------------------------------------------------------
// Export and account deletion

export async function exportUserData(db: D1Database, userId: string) {
  const all = async (sql: string) => (await db.prepare(sql).bind(userId).all<Row>()).results;
  const [profile, settings, categories, subcategories, accounts, friends, transactions, splits, settlements, rules, tags, tagLinks] = await Promise.all([
    db.prepare('SELECT name, email, created_at AS createdAt FROM users WHERE id = ?').bind(userId).first<Row>(),
    db.prepare('SELECT monthly_spending_limit AS monthlySpendingLimit FROM user_settings WHERE user_id = ?').bind(userId).first<Row>(),
    all('SELECT id, name, icon, kind, monthly_limit AS monthlyLimit, archived FROM categories WHERE user_id = ? ORDER BY name'),
    all(`SELECT s.id, s.category_id AS categoryId, s.name, s.monthly_limit AS monthlyLimit
      FROM subcategories s JOIN categories c ON c.id = s.category_id WHERE c.user_id = ? ORDER BY s.name`),
    all('SELECT id, name, type, provider, masked_id AS maskedId, active FROM accounts WHERE user_id = ? ORDER BY name'),
    all(`SELECT f.id, f.name, f.email, f.phone, ${friendBalanceSql} AS balance FROM friends f WHERE f.user_id = ? ORDER BY f.name`),
    all(`SELECT id, amount, currency, type, review_status AS reviewStatus, description, merchant, merchant_raw AS merchantRaw,
        occurred_at AS occurredAt, category_id AS categoryId, subcategory_id AS subcategoryId, category_source AS categorySource,
        account_id AS accountId, transfer_account_id AS transferAccountId, paid_by_friend_id AS paidByFriendId, note,
        created_at AS createdAt, updated_at AS updatedAt
      FROM transactions WHERE user_id = ? ORDER BY occurred_at DESC, created_at DESC`),
    all(`SELECT ts.id, ts.transaction_id AS transactionId, ts.friend_id AS friendId, ts.label, ts.amount, ts.is_user AS isUser
      FROM transaction_splits ts JOIN transactions t ON t.id = ts.transaction_id WHERE t.user_id = ? ORDER BY ts.id`),
    all(`SELECT id, friend_id AS friendId, amount, direction, note, settled_at AS settledAt, created_at AS createdAt
      FROM friend_settlements WHERE user_id = ? ORDER BY settled_at DESC`),
    all(`SELECT id, merchant_key AS merchantKey, merchant_name AS merchantName, category_id AS categoryId,
        subcategory_id AS subcategoryId, created_at AS createdAt, updated_at AS updatedAt
      FROM merchant_rules WHERE user_id = ? ORDER BY merchant_name`),
    all('SELECT id, name, created_at AS createdAt FROM tags WHERE user_id = ? ORDER BY name'),
    all(`SELECT tt.transaction_id AS transactionId, tg.name FROM transaction_tags tt
      JOIN tags tg ON tg.id = tt.tag_id AND tg.user_id = tt.user_id WHERE tt.user_id = ? ORDER BY tg.name`),
  ]);
  const tagMap = new Map<string, string[]>();
  for (const link of tagLinks) tagMap.set(link.transactionId, [...(tagMap.get(link.transactionId) || []), String(link.name)]);
  const splitMap = new Map<string, Row[]>();
  for (const split of splits) {
    const list = splitMap.get(split.transactionId) || [];
    list.push({ id: split.id, friendId: split.friendId || null, label: split.label, amount: Number(split.amount), isUser: Boolean(split.isUser) });
    splitMap.set(split.transactionId, list);
  }
  const subMap = new Map<string, Row[]>();
  for (const sub of subcategories) {
    const list = subMap.get(sub.categoryId) || [];
    list.push({ id: sub.id, name: sub.name, monthlyLimit: sub.monthlyLimit ?? null });
    subMap.set(sub.categoryId, list);
  }
  return {
    format: 'expensepilot-export',
    version: 1,
    exportedAt: new Date().toISOString(),
    profile: profile ? { name: profile.name, email: profile.email, createdAt: profile.createdAt } : null,
    settings: { monthlySpendingLimit: settings?.monthlySpendingLimit ?? null },
    categories: categories.map(c => ({ ...c, archived: Boolean(c.archived), subcategories: subMap.get(c.id) || [] })),
    accounts: accounts.map(a => ({ ...a, active: Boolean(a.active) })),
    friends: friends.map(f => ({ ...f, balance: round2(f.balance) })),
    transactions: transactions.map(t => ({ ...t, amount: Number(t.amount), splits: splitMap.get(t.id) || [], tags: tagMap.get(t.id) || [] })),
    settlements: settlements.map(s => ({ ...s, amount: Number(s.amount) })),
    merchantRules: rules,
    tags,
  };
}

export const DELETE_CONFIRMATION = 'DELETE';

/** Deletes the user and everything they own. Tables without ON DELETE CASCADE to users are cleared first. */
export async function deleteUserAccount(db: D1Database, userId: string) {
  await db.batch([
    db.prepare('DELETE FROM agent_audit WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM agent_drafts WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM merchant_rule_applications WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM merchant_rules WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM transaction_tags WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM tags WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM friend_settlements WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM transaction_splits WHERE transaction_id IN (SELECT id FROM transactions WHERE user_id = ?)').bind(userId),
    db.prepare('DELETE FROM imported_messages WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM transactions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------
// Category budgets

/** Current month as YYYY-MM in India time (the app's currency and audience). */
export function currentMonth(now = new Date()) {
  return istMonth(now);
}

export async function categoryBudgets(db: D1Database, userId: string, month = currentMonth()) {
  const rows = (await db.prepare(`
    SELECT c.id, c.name, c.icon, c.monthly_limit AS monthlyLimit,
      COALESCE((
        SELECT SUM(t.amount) FROM transactions t
        WHERE t.user_id = c.user_id AND t.category_id = c.id AND t.review_status = 'APPROVED'
          AND t.type = 'EXPENSE' AND ${istMonthSql('t.occurred_at')} = ?
      ), 0) + COALESCE((
        SELECT SUM(ts.amount) FROM transaction_splits ts JOIN transactions t ON t.id = ts.transaction_id
        WHERE t.user_id = c.user_id AND t.category_id = c.id AND t.review_status = 'APPROVED'
          AND t.type = 'FRIEND_EXPENSE' AND ts.is_user = 1 AND ${istMonthSql('t.occurred_at')} = ?
      ), 0) AS spent
    FROM categories c
    WHERE c.user_id = ? AND c.archived = 0 AND c.kind != 'income' AND c.monthly_limit IS NOT NULL AND c.monthly_limit > 0
    ORDER BY c.name
  `).bind(month, month, userId).all<Row>()).results;
  const budgets = rows.map(row => {
    const limit = Number(row.monthlyLimit);
    const spent = round2(row.spent);
    const percent = limit > 0 ? Math.round((spent / limit) * 100) : 0;
    return {
      categoryId: row.id, name: row.name, icon: row.icon || null, limit, spent,
      remaining: round2(limit - spent), percent,
      status: spent > limit ? 'over' : percent >= 80 ? 'warning' : 'ok',
    };
  });
  return { month, budgets };
}

async function setCategoryBudget(db: D1Database, userId: string, categoryId: string, value: unknown) {
  const category = await db.prepare('SELECT id, kind FROM categories WHERE id = ? AND user_id = ? AND archived = 0').bind(categoryId, userId).first<Row>();
  if (!category) return json({ error: 'Category not found.' }, 404);
  if (category.kind === 'income') return json({ error: 'Budgets are only for spending categories.' }, 400);
  let limit: number | null = null;
  if (value !== null && value !== '' && value !== undefined) {
    limit = round2(Number(value));
    if (!Number.isFinite(limit) || limit <= 0 || limit > 1_000_000_000) return json({ error: 'Enter a budget greater than zero, or clear it.' }, 400);
  }
  await db.prepare('UPDATE categories SET monthly_limit = ? WHERE id = ? AND user_id = ?').bind(limit, categoryId, userId).run();
  return json({ id: categoryId, monthlyLimit: limit });
}

// ---------------------------------------------------------------------------------------------------------------
// Routing

const settlementsPath = /^\/friends\/([^/]+)\/settlements(?:\/([^/]+))?$/;
const budgetPath = /^\/categories\/([^/]+)\/budget$/;

export function isUserFeaturesPath(path: string) {
  return settlementsPath.test(path) || budgetPath.test(path)
    || path === '/account' || path === '/account/export.json' || path === '/budgets';
}

const isJsonRequest = (request: Request) => (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() === 'application/json';

export async function userFeaturesRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  const settlement = path.match(settlementsPath);
  if (settlement) {
    const friendId = decodeURIComponent(settlement[1]);
    const settlementId = settlement[2] ? decodeURIComponent(settlement[2]) : null;
    if (!settlementId && method === 'GET') {
      const friend = await friendWithBalance(db, userId, friendId);
      if (!friend) return json({ error: 'Friend not found.' }, 404);
      return json({ friend, settlements: await settlementsFor(db, userId, friendId) });
    }
    if (!settlementId && method === 'POST') {
      if (!isJsonRequest(request)) return json({ error: 'Expected a JSON body.' }, 415);
      const body: any = await request.json().catch(() => ({}));
      const result = await recordSettlement(db, userId, friendId, body || {});
      if ('error' in result) return json({ error: result.error }, result.status);
      return json({ settlement: result.settlement, balance: result.balance }, 201);
    }
    if (settlementId && method === 'DELETE') {
      const deleted = await db.prepare('DELETE FROM friend_settlements WHERE id = ? AND friend_id = ? AND user_id = ?').bind(settlementId, friendId, userId).run();
      if (!deleted.meta?.changes) return json({ error: 'Settlement not found.' }, 404);
      const friend = await friendWithBalance(db, userId, friendId);
      return json({ ok: true, balance: friend?.balance ?? 0 });
    }
    return json({ error: 'Method not allowed' }, 405);
  }

  if (path === '/account/export.json' && method === 'GET') {
    const data = await exportUserData(db, userId);
    return new Response(JSON.stringify(data, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="expensepilot-export-${data.exportedAt.slice(0, 10)}.json"`,
        'cache-control': 'no-store',
      },
    });
  }

  if (path === '/account' && method === 'DELETE') {
    if (!isJsonRequest(request)) return json({ error: 'Expected a JSON body.' }, 415);
    const body: any = await request.json().catch(() => ({}));
    if (body?.confirm !== DELETE_CONFIRMATION) return json({ error: `Type ${DELETE_CONFIRMATION} to confirm account deletion.` }, 400);
    await deleteUserAccount(db, userId);
    return json({ ok: true }, 200, { 'set-cookie': 'ep_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });
  }

  if (path === '/budgets' && method === 'GET') {
    const month = url.searchParams.get('month') || currentMonth();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: 'Month must look like 2026-12.' }, 400);
    return json(await categoryBudgets(db, userId, month));
  }

  const budget = path.match(budgetPath);
  if (budget && method === 'PATCH') {
    const body: any = await request.json().catch(() => ({}));
    return setCategoryBudget(db, userId, decodeURIComponent(budget[1]), body?.monthlyLimit);
  }

  return json({ error: 'Method not allowed' }, 405);
}
