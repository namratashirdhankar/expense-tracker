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

// Income categories only apply to income; expense categories to spending; 'both' to either (the same rule the
// agent's category check uses). Transfers never get a category.
const EXPENSE_TYPES = ['EXPENSE', 'FRIEND_EXPENSE', 'INVESTMENT'];
export function typesForCategoryKind(kind: string | null | undefined) {
  if (kind === 'income') return ['INCOME'];
  if (kind === 'both') return [...EXPENSE_TYPES, 'INCOME'];
  return EXPENSE_TYPES;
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

/**
 * Loads all of the user's usable rules in one query and returns an in-memory matcher with findRule's semantics.
 * Bulk paths (statement import) use this instead of a query per merchant, keeping D1 queries per request constant.
 */
export async function loadRuleMatcher(db: D1Database, userId: string): Promise<(merchantKey: string, type: string) => RuleMatch | null> {
  const rows = (await db.prepare(`
    SELECT r.id, r.merchant_key, r.category_id, r.subcategory_id, c.kind
    FROM merchant_rules r
    JOIN categories c ON c.id = r.category_id AND c.user_id = r.user_id AND c.archived = 0
    WHERE r.user_id = ?
  `).bind(userId).all<Row>()).results;
  const byKey = new Map(rows.map(rule => [String(rule.merchant_key), rule]));
  return (merchantKey, type) => {
    const rule = merchantKey && type !== 'TRANSFER' ? byKey.get(merchantKey) : undefined;
    if (!rule || !typesForCategoryKind(rule.kind).includes(type)) return null;
    return { ruleId: rule.id, categoryId: rule.category_id, subcategoryId: rule.subcategory_id || null };
  };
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

/**
 * Recategorize the user's other transactions of the rule's merchant. Review status is never changed.
 * The previous category of every changed row is recorded so the apply can be undone (see undoRuleApplication).
 */
export async function applyRuleToOthers(db: D1Database, userId: string, ruleId: string, now = new Date()) {
  const rule = await ruleWithKind(db, userId, ruleId);
  if (!rule) return null;
  await ensureMerchantKeys(db, userId);
  const where = othersWhere({ ...rule, user_id: userId });
  const previous = (await db.prepare(`
    SELECT id, category_id, subcategory_id, category_source FROM transactions WHERE ${where.sql}
  `).bind(...where.params).all<Row>()).results;
  if (!previous.length) return { updated: 0, applicationId: null };
  const applicationId = crypto.randomUUID();
  const stamp = now.toISOString();
  const ids = JSON.stringify(previous.map(row => row.id));
  // One transaction: record the undo snapshot, then update exactly the snapshotted rows that still differ
  // (a row inserted or changed between the SELECT and this batch is never touched without a snapshot).
  const [, update] = await db.batch([
    db.prepare(`
      INSERT INTO merchant_rule_applications (id, user_id, rule_id, category_id, subcategory_id, previous, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(applicationId, userId, ruleId, rule.category_id, rule.subcategory_id ?? null, JSON.stringify(previous), stamp),
    db.prepare(`
      UPDATE transactions SET category_id = ?, subcategory_id = ?, category_source = 'rule', updated_at = ?
      WHERE id IN (SELECT value FROM json_each(?)) AND ${where.sql}
      RETURNING id
    `).bind(rule.category_id, rule.subcategory_id ?? null, stamp, ids, ...where.params),
  ]);
  // Count RETURNING rows, not meta.changes: D1 includes rows changed by triggers (transactions_bump_version).
  const updated = (update?.results ?? []).length;
  await db.prepare('UPDATE merchant_rule_applications SET updated_count = ? WHERE id = ?').bind(updated, applicationId).run();
  return { updated, applicationId };
}

export const UNDO_WINDOW_MS = 10 * 60 * 1000;
const APPLICATION_RETENTION_MS = 24 * 60 * 60 * 1000;

export type UndoResult =
  | { status: 'not_found' }
  | { status: 'expired' }
  | { status: 'ok'; restored: number; skipped: number; alreadyUndone: boolean };

/**
 * Undo an "apply to others": restore each affected row's previous category_id / subcategory_id / category_source.
 * - User-scoped (another user's application is "not found"), allowed for UNDO_WINDOW_MS after the apply.
 * - Idempotent: a second undo restores nothing and returns the first undo's counts.
 * - Never clobbers later edits: only rows that still carry exactly what the apply wrote (the rule's category,
 *   subcategory and category_source = 'rule') are restored; the rest are reported as skipped. Rows whose
 *   previous category or subcategory has since been deleted are skipped too.
 */
export async function undoRuleApplication(db: D1Database, userId: string, applicationId: string, now = new Date()): Promise<UndoResult> {
  const app = await db.prepare('SELECT * FROM merchant_rule_applications WHERE id = ? AND user_id = ?').bind(applicationId, userId).first<Row>();
  if (!app) return { status: 'not_found' };
  if (app.undone_at) return { status: 'ok', restored: Number(app.restored_count || 0), skipped: Number(app.skipped_count || 0), alreadyUndone: true };
  if (now.getTime() - Date.parse(app.created_at) > UNDO_WINDOW_MS) return { status: 'expired' };
  const stamp = now.toISOString();
  // Claim the undo first so concurrent requests restore at most once.
  const claim = await db.prepare('UPDATE merchant_rule_applications SET undone_at = ? WHERE id = ? AND user_id = ? AND undone_at IS NULL')
    .bind(stamp, applicationId, userId).run();
  if (!Number(claim.meta?.changes || 0)) return undoRuleApplication(db, userId, applicationId, now);
  const total = (JSON.parse(app.previous || '[]') as unknown[]).length;
  const restore = await db.prepare(`
    UPDATE transactions
    SET category_id = p.category_id, subcategory_id = p.subcategory_id, category_source = p.category_source, updated_at = ?
    FROM (
      SELECT json_extract(value, '$.id') AS id, json_extract(value, '$.category_id') AS category_id,
        json_extract(value, '$.subcategory_id') AS subcategory_id, json_extract(value, '$.category_source') AS category_source
      FROM json_each(?)
    ) AS p
    WHERE transactions.id = p.id AND transactions.user_id = ?
      AND transactions.category_id IS ? AND transactions.subcategory_id IS ? AND transactions.category_source = 'rule'
      AND (p.category_id IS NULL OR EXISTS (SELECT 1 FROM categories c WHERE c.id = p.category_id AND c.user_id = ?))
      AND (p.subcategory_id IS NULL OR EXISTS (SELECT 1 FROM subcategories s WHERE s.id = p.subcategory_id AND s.category_id = p.category_id))
    RETURNING transactions.id
  `).bind(stamp, app.previous, userId, app.category_id ?? null, app.subcategory_id ?? null, userId).all();
  // Count RETURNING rows, not meta.changes: D1 includes rows changed by triggers (transactions_bump_version).
  const restored = restore.results.length;
  const skipped = Math.max(0, total - restored);
  await db.prepare('UPDATE merchant_rule_applications SET restored_count = ?, skipped_count = ? WHERE id = ?').bind(restored, skipped, applicationId).run();
  return { status: 'ok', restored, skipped, alreadyUndone: false };
}

/** Daily cleanup (scheduled handler): undo records are only useful for minutes; drop them after a day. */
export async function cleanupRuleApplications(db: D1Database, now = new Date()) {
  const cutoff = new Date(now.getTime() - APPLICATION_RETENTION_MS).toISOString();
  const result = await db.prepare('DELETE FROM merchant_rule_applications WHERE created_at < ?').bind(cutoff).run();
  return { ruleApplicationsDeleted: Number(result.meta?.changes || 0) };
}

/** Which rule would categorize a new transaction with this merchant text and type (Add form "Auto" hint). */
export async function matchRule(db: D1Database, userId: string, text: string, type = 'EXPENSE') {
  const merchant = normalizeMerchant(text);
  const rule = await findRule(db, userId, merchant.key, type.toUpperCase());
  if (!rule) return { merchantKey: merchant.key, match: null };
  const row = await db.prepare(`
    SELECT r.merchant_name, c.name AS category_name, c.icon AS category_icon, s.name AS subcategory_name
    FROM merchant_rules r JOIN categories c ON c.id = r.category_id
    LEFT JOIN subcategories s ON s.id = r.subcategory_id
    WHERE r.id = ? AND r.user_id = ?
  `).bind(rule.ruleId, userId).first<Row>();
  return {
    merchantKey: merchant.key,
    match: {
      ruleId: rule.ruleId,
      merchantName: row?.merchant_name || merchant.name,
      category: { id: rule.categoryId, name: row?.category_name, icon: row?.category_icon || null },
      subcategory: rule.subcategoryId ? { id: rule.subcategoryId, name: row?.subcategory_name } : null,
    },
  };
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

export const isMerchantRulesPath = (path: string) => path === '/merchant-rules'
  || /^\/merchant-rules\/[^/]+(?:\/apply)?$/.test(path)
  || /^\/merchant-rules\/applications\/[^/]+\/undo$/.test(path);

/**
 * GET /merchant-rules, GET /merchant-rules/match?text=&type=, DELETE /merchant-rules/:id,
 * GET (preview) and POST /merchant-rules/:id/apply, POST /merchant-rules/applications/:id/undo.
 */
export async function merchantRulesRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === '/merchant-rules/match') {
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    const text = (url.searchParams.get('text') || '').slice(0, 200);
    const type = (url.searchParams.get('type') || 'EXPENSE').toUpperCase();
    return json(await matchRule(db, userId, text, type));
  }
  const undo = path.match(/^\/merchant-rules\/applications\/([^/]+)\/undo$/);
  if (undo) {
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const result = await undoRuleApplication(db, userId, decodeURIComponent(undo[1]));
    if (result.status === 'not_found') return json({ error: 'Nothing to undo' }, 404);
    if (result.status === 'expired') return json({ error: 'Undo is no longer available for this change.' }, 410);
    return json({ ok: true, restored: result.restored, skipped: result.skipped, alreadyUndone: result.alreadyUndone });
  }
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
