// Merchant rules: "transactions from this merchant belong in this category".
//
// - A rule is upserted when the user sets or changes a transaction's category in Review (one rule per merchant_key).
// - New Gmail imports, and manual entries without a category, get the rule's category pre-filled with
//   category_source = 'rule'. They are never auto-approved: they stay PENDING in the Review Inbox.
// - "Apply to others" recategorizes the user's other transactions of that merchant (pending and approved),
//   only changing category/subcategory, never review status or amounts.
import { normalizeMerchant } from './merchant';

type Row = Record<string, any>;
export type RuleMatch = { ruleId: string; categoryId: string; subcategoryId: string | null };
export type OthersPreview = { count: number; pending: number; approved: number };

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

// Income categories only apply to income; expense categories to spending. Transfers never get a category.
const EXPENSE_TYPES = ['EXPENSE', 'FRIEND_EXPENSE', 'INVESTMENT'];
export function typesForCategoryKind(kind: string | null | undefined) {
  return kind === 'income' ? ['INCOME'] : EXPENSE_TYPES;
}
const placeholders = (values: unknown[]) => values.map(() => '?').join(',');

/** Merchant identity of a transaction: raw text first (never lost), then the stored display name, then description. */
export function merchantOf(row: { merchant_raw?: string | null; merchant?: string | null; description?: string | null }) {
  return normalizeMerchant(row.merchant_raw || row.merchant || row.description || '');
}

/** The rule (if any) that should pre-fill a new transaction of this merchant and type. */
export async function findRule(db: D1Database, userId: string, merchantKey: string, type: string): Promise<RuleMatch | null> {
  if (!merchantKey || type === 'TRANSFER') return null;
  const rule = await db.prepare(`
    SELECT r.id, r.category_id, r.subcategory_id, c.kind
    FROM merchant_rules r
    JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id AND c.archived = 0
    WHERE r.user_id = ? AND r.merchant_key = ?
  `).bind(userId, merchantKey).first<Row>();
  if (!rule || !typesForCategoryKind(rule.kind).includes(type)) return null;
  return { ruleId: rule.id, categoryId: rule.category_id, subcategoryId: rule.subcategory_id || null };
}

/** Upsert the rule for this transaction's merchant. Category ownership must already be validated by the caller. */
export async function upsertRuleForTransaction(db: D1Database, userId: string, tx: Row, categoryId: string, subcategoryId: string | null) {
  if (tx.type === 'TRANSFER') return null;
  const merchant = merchantOf(tx);
  if (!merchant.key) return null;
  const now = new Date().toISOString();
  await db.prepare(`
    INSERT INTO merchant_rules (id, user_id, merchant_key, merchant_name, category_id, subcategory_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, merchant_key) DO UPDATE SET
      merchant_name = excluded.merchant_name,
      category_id = excluded.category_id,
      subcategory_id = excluded.subcategory_id,
      updated_at = excluded.updated_at
  `).bind(crypto.randomUUID(), userId, merchant.key, merchant.name, categoryId, subcategoryId, now, now).run();
  // Remember the key on the transaction itself (legacy rows have none yet).
  if (tx.id && tx.merchant_key !== merchant.key) {
    await db.prepare('UPDATE transactions SET merchant_key = ? WHERE id = ? AND user_id = ?').bind(merchant.key, tx.id, userId).run();
  }
  return db.prepare('SELECT id, merchant_key AS merchantKey, merchant_name AS merchantName FROM merchant_rules WHERE user_id = ? AND merchant_key = ?')
    .bind(userId, merchant.key).first<{ id: string; merchantKey: string; merchantName: string }>();
}

/**
 * Lazy backfill: rows created before migration 0008 (or by code paths that don't set it) have no merchant_key.
 * Compute it once per row so they can be matched by "apply to others". Only merchant_key is written; merchant,
 * description and merchant_raw are left untouched. Rows with no recognisable merchant get '' so they are not revisited.
 */
export async function ensureMerchantKeys(db: D1Database, userId: string) {
  const rows = (await db.prepare(`
    SELECT id, merchant, merchant_raw, description FROM transactions
    WHERE user_id = ? AND merchant_key IS NULL
  `).bind(userId).all<Row>()).results;
  for (let i = 0; i < rows.length; i += 50) {
    await db.batch(rows.slice(i, i + 50).map(row => db
      .prepare('UPDATE transactions SET merchant_key = ? WHERE id = ? AND user_id = ? AND merchant_key IS NULL')
      .bind(merchantOf(row).key, row.id, userId)));
  }
  return rows.length;
}

async function ruleWithKind(db: D1Database, userId: string, ruleId: string) {
  return db.prepare(`
    SELECT r.id, r.merchant_key, r.merchant_name, r.category_id, r.subcategory_id, c.kind
    FROM merchant_rules r JOIN categories c ON c.id = r.category_id
    WHERE r.id = ? AND r.user_id = ?
  `).bind(ruleId, userId).first<Row>();
}

// Transactions of the rule's merchant (and a matching type) whose category differs from the rule.
function othersWhere(rule: Row) {
  const types = typesForCategoryKind(rule.kind);
  return {
    sql: `user_id = ? AND merchant_key = ? AND type IN (${placeholders(types)})
      AND (category_id IS NULL OR category_id != ? OR COALESCE(subcategory_id, '') != COALESCE(?, ''))`,
    params: [rule.user_id ?? null, rule.merchant_key, ...types, rule.category_id, rule.subcategory_id ?? null],
  };
}

export async function previewOthers(db: D1Database, userId: string, ruleId: string): Promise<OthersPreview | null> {
  const rule = await ruleWithKind(db, userId, ruleId);
  if (!rule) return null;
  await ensureMerchantKeys(db, userId);
  const where = othersWhere({ ...rule, user_id: userId });
  const row = await db.prepare(`
    SELECT COUNT(*) AS count,
      COALESCE(SUM(CASE WHEN review_status = 'PENDING' THEN 1 ELSE 0 END), 0) AS pending
    FROM transactions WHERE ${where.sql}
  `).bind(...where.params).first<Row>();
  const count = Number(row?.count || 0);
  const pending = Number(row?.pending || 0);
  return { count, pending, approved: count - pending };
}

/** Recategorize the user's other transactions of the rule's merchant. Review status is never changed. */
export async function applyRuleToOthers(db: D1Database, userId: string, ruleId: string) {
  const rule = await ruleWithKind(db, userId, ruleId);
  if (!rule) return null;
  await ensureMerchantKeys(db, userId);
  const where = othersWhere({ ...rule, user_id: userId });
  const result = await db.prepare(`
    UPDATE transactions SET category_id = ?, subcategory_id = ?, category_source = 'rule', updated_at = ?
    WHERE ${where.sql}
  `).bind(rule.category_id, rule.subcategory_id ?? null, new Date().toISOString(), ...where.params).run();
  return { updated: Number(result.meta?.changes || 0) };
}

export async function listRules(db: D1Database, userId: string) {
  const rows = (await db.prepare(`
    SELECT r.id, r.merchant_key, r.merchant_name, r.created_at, r.updated_at,
      r.category_id, c.name AS category_name, c.icon AS category_icon,
      r.subcategory_id, s.name AS subcategory_name
    FROM merchant_rules r
    JOIN categories c ON c.id = r.category_id
    LEFT JOIN subcategories s ON s.id = r.subcategory_id
    WHERE r.user_id = ?
    ORDER BY r.merchant_name COLLATE NOCASE
  `).bind(userId).all<Row>()).results;
  return rows.map(row => ({
    id: row.id,
    merchantKey: row.merchant_key,
    merchantName: row.merchant_name,
    category: { id: row.category_id, name: row.category_name, icon: row.category_icon },
    subcategory: row.subcategory_id ? { id: row.subcategory_id, name: row.subcategory_name } : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export const isMerchantRulesPath = (path: string) => path === '/merchant-rules' || /^\/merchant-rules\/[^/]+(?:\/apply)?$/.test(path);

/** GET /merchant-rules, DELETE /merchant-rules/:id, GET (preview) and POST /merchant-rules/:id/apply. */
export async function merchantRulesRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === '/merchant-rules') {
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    return json(await listRules(db, userId));
  }
  const apply = path.match(/^\/merchant-rules\/([^/]+)\/apply$/);
  if (apply) {
    const id = decodeURIComponent(apply[1]);
    if (request.method === 'GET') {
      const preview = await previewOthers(db, userId, id);
      return preview ? json(preview) : json({ error: 'Rule not found' }, 404);
    }
    if (request.method === 'POST') {
      const result = await applyRuleToOthers(db, userId, id);
      return result ? json({ ok: true, ...result }) : json({ error: 'Rule not found' }, 404);
    }
    return json({ error: 'Method not allowed' }, 405);
  }
  const single = path.match(/^\/merchant-rules\/([^/]+)$/);
  if (single && request.method === 'DELETE') {
    const result = await db.prepare('DELETE FROM merchant_rules WHERE id = ? AND user_id = ?').bind(decodeURIComponent(single[1]), userId).run();
    return Number(result.meta?.changes || 0) ? json({ ok: true }) : json({ error: 'Rule not found' }, 404);
  }
  return json({ error: 'Method not allowed' }, 405);
}

/** After a user (re)categorizes a transaction: upsert the rule and report how many other transactions it could update. */
export async function learnFromCategoryChange(db: D1Database, userId: string, tx: Row, categoryId: string, subcategoryId: string | null) {
  const rule = await upsertRuleForTransaction(db, userId, tx, categoryId, subcategoryId);
  if (!rule) return null;
  const others = await previewOthers(db, userId, rule.id);
  return { ...rule, others: others || { count: 0, pending: 0, approved: 0 } };
}
