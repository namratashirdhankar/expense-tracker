import { consumeStatement, findWriteApproval, gateSql } from './write-approvals';

interface AgentToolsEnv { DB: D1Database; AGENT_SHARED_SECRET?: string }
type Row = Record<string, any>;
class InputError extends Error { constructor(message: string, public status = 400) { super(message); } }
class WriteApprovalError extends Error {}
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const encoder = new TextEncoder();
const operationPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const plainTypes = ['EXPENSE', 'INCOME', 'INVESTMENT'];
const fields = ['amount', 'description', 'occurredAt', 'categoryId', 'subcategoryId', 'accountId', 'note'];

function decode(segment: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error('invalid token');
  return Uint8Array.from(atob(segment.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
}

// The caller's business identity comes only from a short-lived server-signed delegation.
export async function verifyAgentToken(token: string, secret: string, now = Math.floor(Date.now() / 1000)): Promise<string | null> {
  try {
    if (secret.length < 32 || token.length > 4096) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const header = JSON.parse(new TextDecoder().decode(decode(parts[0])));
    if (header.alg !== 'HS256' || (header.typ !== undefined && header.typ !== 'JWT')) return null;
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    if (!await crypto.subtle.verify('HMAC', key, decode(parts[2]), encoder.encode(parts[0] + '.' + parts[1]))) return null;
    const claims = JSON.parse(new TextDecoder().decode(decode(parts[1])));
    if (claims.iss !== 'expensepilot' || claims.aud !== 'expensepilot-agent' || typeof claims.sub !== 'string' || !idPattern.test(claims.sub)) return null;
    if (!Number.isInteger(claims.iat) || !Number.isInteger(claims.exp) || claims.iat > now + 10 || claims.exp <= now || claims.exp <= claims.iat || claims.exp - claims.iat > 300) return null;
    return claims.sub;
  } catch { return null; }
}

function date(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
function identifier(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string' || !idPattern.test(value)) throw new InputError(`Invalid ${label}.`);
  return value;
}
function amount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e9 || Math.abs(Math.round(value * 100) - value * 100) > 1e-7) throw new InputError('Amount must be positive INR with at most two decimal places.');
  return value;
}
function text(value: unknown, label: string, limit: number, nullable = false): string | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || (!nullable && !value.trim()) || value.trim().length > limit) throw new InputError(`Invalid ${label}.`);
  return value.trim() || null;
}
function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !date(value.slice(0, 10)) || Number.isNaN(Date.parse(value))) throw new InputError('Use a valid ISO timestamp with timezone for occurredAt.');
  return new Date(value).toISOString();
}
async function body(request: Request): Promise<Row> {
  if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new InputError('Use application/json.', 415);
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  if (reader) for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 16384) { await reader.cancel(); throw new InputError('Request is too large.', 413); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let cursor = 0;
  for (const chunk of chunks) { bytes.set(chunk, cursor); cursor += chunk.byteLength; }
  const raw = new TextDecoder().decode(bytes);
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new InputError('Invalid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError('Send a JSON object.');
  return value as Row;
}
function strict(value: Row, allowed: string[]) {
  if (Object.keys(value).some(key => !allowed.includes(key))) throw new InputError('Unexpected transaction field.');
}
function changes(value: Row): Row {
  const result: Row = {};
  if ('amount' in value) result.amount = amount(value.amount);
  if ('description' in value) result.description = text(value.description, 'description', 200);
  if ('occurredAt' in value) result.occurredAt = timestamp(value.occurredAt);
  for (const key of ['categoryId', 'subcategoryId', 'accountId']) if (key in value) result[key] = identifier(value[key], key);
  if ('note' in value) result.note = text(value.note, 'note', 2000, true);
  return result;
}
async function references(db: D1Database, user: string, value: Row) {
  if (value.categoryId) {
    const category = await db.prepare('SELECT id,kind FROM categories WHERE id = ? AND user_id = ? AND archived = 0').bind(value.categoryId, user).first<Row>();
    if (!category) throw new InputError('Category not found.', 404);
    if (value.type === 'INCOME' && !['income', 'both'].includes(category.kind) || value.type !== 'INCOME' && !['expense', 'both'].includes(category.kind)) throw new InputError('Category does not match the transaction type.');
  }
  if (value.subcategoryId && (!value.categoryId || !await db.prepare('SELECT s.id FROM subcategories s JOIN categories c ON c.id = s.category_id WHERE s.id = ? AND c.id = ? AND c.user_id = ? AND c.archived = 0').bind(value.subcategoryId, value.categoryId, user).first())) throw new InputError('Subcategory does not belong to the selected category.', 404);
  if (value.accountId && !await db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ? AND active = 1').bind(value.accountId, user).first()) throw new InputError('Payment account not found.', 404);
}
const selection = `SELECT t.*, c.name AS category_name, s.name AS subcategory_name, a.name AS account_name
  FROM transactions t LEFT JOIN categories c ON c.id = t.category_id LEFT JOIN subcategories s ON s.id = t.subcategory_id LEFT JOIN accounts a ON a.id = t.account_id`;
function transaction(row: Row): Row {
  return { id: row.id, amount: row.amount, currency: row.currency, type: row.type, reviewStatus: row.review_status, description: row.description, merchant: row.merchant,
    occurredAt: row.occurred_at, categoryId: row.category_id, subcategoryId: row.subcategory_id, accountId: row.account_id, note: row.note, version: row.version,
    category: row.category_id ? { id: row.category_id, name: row.category_name } : null, subcategory: row.subcategory_id ? { id: row.subcategory_id, name: row.subcategory_name } : null,
    account: row.account_id ? { id: row.account_id, name: row.account_name } : null, updatedAt: row.updated_at };
}
function filter(url: URL, user: string, summary = false) {
  const allowed = summary ? ['fromDate', 'toDate', 'categoryId'] : ['query', 'fromDate', 'toDate', 'type', 'categoryId', 'limit', 'offset'];
  for (const key of url.searchParams.keys()) if (!allowed.includes(key)) throw new InputError('Unknown filter.');
  const where = ['t.user_id = ?'], params: unknown[] = [user];
  const from = url.searchParams.get('fromDate'), to = url.searchParams.get('toDate');
  if (summary && (!from || !to)) throw new InputError('Specify fromDate and toDate.');
  if (from && !date(from) || to && !date(to)) throw new InputError('Use YYYY-MM-DD for date filters.');
  if (from && to && (from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000)) throw new InputError('Date range must be ordered and at most one year.');
  if (from) { where.push('julianday(t.occurred_at) >= julianday(?)'); params.push(from + 'T00:00:00+05:30'); }
  if (to) { where.push('julianday(t.occurred_at) < julianday(?)'); params.push(new Date(Date.parse(to) + 86400000).toISOString().slice(0, 10) + 'T00:00:00+05:30'); }
  const query = url.searchParams.get('query');
  if (query) {
    if (query.length > 200) throw new InputError('Search is too long.');
    const pattern = '%' + query.replace(/[\\%_]/g, '\\$&') + '%';
    where.push("(t.description LIKE ? ESCAPE '\\' OR t.merchant LIKE ? ESCAPE '\\')"); params.push(pattern, pattern);
  }
  const type = url.searchParams.get('type');
  if (type) { if (!['EXPENSE', 'INCOME', 'INVESTMENT', 'TRANSFER', 'FRIEND_EXPENSE', 'REFUND', 'SETTLEMENT_PAID', 'SETTLEMENT_RECEIVED'].includes(type)) throw new InputError('Invalid transaction type.'); where.push('t.type = ?'); params.push(type); }
  const category = url.searchParams.get('categoryId');
  if (category) { identifier(category, 'categoryId'); where.push('t.category_id = ?'); params.push(category); }
  return { sql: where.join(' AND '), params, from, to };
}
function integer(value: string | null, fallback: number, min: number, max: number): number {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) throw new InputError('Invalid pagination.');
  return Number(value);
}
// Approval is required for every write: a missing, expired, used, mismatched or foreign approval stops the write here.
function requireApproval(id: string | null): string {
  if (!id) throw new WriteApprovalError();
  return id;
}
async function hash(value: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))].map(n => n.toString(16).padStart(2, '0')).join('');
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Row)[key])).join(',') + '}';
  return JSON.stringify(value);
}

export async function agentToolsRequest(request: Request, env: AgentToolsEnv): Promise<Response> {
  if (!env.AGENT_SHARED_SECRET || env.AGENT_SHARED_SECRET.length < 32) return json({ error: 'Shared agent tools are not configured.' }, 503);
  const bearer = /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') || '');
  const user = bearer && await verifyAgentToken(bearer[1], env.AGENT_SHARED_SECRET);
  if (!user) return json({ error: 'Authentication required.' }, 401);
  const db = env.DB, url = new URL(request.url), path = url.pathname;
  try {
    if (!await db.prepare('SELECT id FROM users WHERE id = ?').bind(user).first()) return json({ error: 'Authentication required.' }, 401);
    if (path === '/agent/tools/bootstrap' && request.method === 'GET') {
      const categories = (await db.prepare('SELECT id,name,icon,kind FROM categories WHERE user_id = ? AND archived = 0 ORDER BY name').bind(user).all<Row>()).results;
      for (const category of categories) category.subcategories = (await db.prepare('SELECT id,name FROM subcategories WHERE category_id = ? ORDER BY name').bind(category.id).all()).results;
      const accounts = (await db.prepare('SELECT id,name,type,provider,masked_id AS maskedId FROM accounts WHERE user_id = ? AND active = 1 ORDER BY name').bind(user).all()).results;
      const friends = (await db.prepare('SELECT id,name FROM friends WHERE user_id = ? ORDER BY name').bind(user).all()).results;
      return json({ categories, accounts, friends });
    }
    if (path === '/agent/tools/summary' && request.method === 'GET') {
      const query = filter(url, user, true);
      const totals = await db.prepare(`SELECT COUNT(*) AS count,
        COALESCE(SUM(CASE WHEN t.type = 'INCOME' THEN t.amount ELSE 0 END),0) AS income,
        COALESCE(SUM(CASE WHEN t.type = 'INVESTMENT' THEN t.amount ELSE 0 END),0) AS investments,
        COALESCE(SUM(CASE WHEN t.type = 'EXPENSE' THEN t.amount WHEN t.type = 'FRIEND_EXPENSE' THEN COALESCE((SELECT SUM(s.amount) FROM transaction_splits s WHERE s.transaction_id = t.id AND s.is_user = 1),t.amount) ELSE 0 END),0) AS expenses
        FROM transactions t WHERE ${query.sql} AND t.review_status = 'APPROVED' AND t.type IN ('INCOME','EXPENSE','INVESTMENT','FRIEND_EXPENSE')`).bind(...query.params).first<Row>();
      return json({ fromDate: query.from, toDate: query.to, timezone: 'Asia/Kolkata', currency: 'INR', ...totals, savings: Number(totals?.income || 0) - Number(totals?.expenses || 0) - Number(totals?.investments || 0) });
    }
    const match = /^\/agent\/tools\/transactions(?:\/([A-Za-z0-9_-]{1,128}))?$/.exec(path);
    if (!match) return json({ error: 'Not found.' }, 404);
    const targetId = match[1];
    if (request.method === 'GET') {
      if (targetId) {
        const row = await db.prepare(selection + ' WHERE t.id = ? AND t.user_id = ?').bind(targetId, user).first<Row>();
        return row ? json(transaction(row)) : json({ error: 'Transaction not found.' }, 404);
      }
      const query = filter(url, user), limit = integer(url.searchParams.get('limit'), 20, 1, 100), offset = integer(url.searchParams.get('offset'), 0, 0, 100000);
      const rows = (await db.prepare(selection + ` WHERE ${query.sql} ORDER BY julianday(t.occurred_at) DESC,t.id LIMIT ? OFFSET ?`).bind(...query.params, limit, offset).all<Row>()).results;
      const count = await db.prepare(`SELECT COUNT(*) AS total FROM transactions t WHERE ${query.sql}`).bind(...query.params).first<Row>();
      return json({ transactions: rows.map(transaction), total: count?.total || 0 });
    }
    if (!(request.method === 'POST' && !targetId || ['PATCH', 'DELETE'].includes(request.method) && targetId)) return json({ error: 'Method not allowed.' }, 405);
    const input = await body(request), method = request.method;
    strict(input, method === 'POST' ? [...fields, 'type', 'operationId'] : method === 'PATCH' ? [...fields, 'version', 'operationId'] : ['version', 'operationId', 'confirm']);
    if (typeof input.operationId !== 'string' || !operationPattern.test(input.operationId)) throw new InputError('Invalid operationId.');
    const fingerprint = await hash(canonical({ path, method, input }));
    const receipt = await db.prepare('SELECT fingerprint,status,result FROM agent_transaction_operations WHERE user_id = ? AND operation_id = ?').bind(user, input.operationId).first<Row>();
    if (receipt) return receipt.fingerprint === fingerprint ? json(JSON.parse(receipt.result), receipt.status) : json({ error: 'Operation ID was already used for another request.' }, 409);
    const now = new Date().toISOString();
    // Every write needs a live approval the user confirmed for these exact arguments (write-approvals.ts).
    const tool = method === 'POST' ? 'create_transaction' : method === 'PATCH' ? 'update_transaction' : 'delete_transaction';
    const approvalArgs: Row = { ...(targetId ? { id: targetId } : {}), ...input };
    delete approvalArgs.operationId; delete approvalArgs.confirm;
    // Checked after validation, right before the write, so input errors still explain themselves.
    const approvalId = async () => await findWriteApproval(db, user, tool, approvalArgs);
    const approvalNow = Date.now();
    let mutation: D1PreparedStatement, result: Row, status: number, approved: string;
    const gate = `EXISTS (SELECT 1 FROM agent_transaction_operations WHERE user_id = ? AND operation_id = ? AND fingerprint = ? AND status = 0) AND ${gateSql}`;
    const gateArgs = () => [user, input.operationId, fingerprint, approved, input.operationId];
    if (method === 'POST') {
      if (!plainTypes.includes(input.type)) throw new InputError('Only expense, income and investment creation is supported.');
      if (!('amount' in input) || !('description' in input) || !('occurredAt' in input)) throw new InputError('Provide amount, description and occurredAt.');
      const value = { categoryId: null, subcategoryId: null, accountId: null, note: null, ...changes(input), type: input.type };
      await references(db, user, value);
      approved = await requireApproval(await approvalId());
      const id = crypto.randomUUID();
      mutation = db.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,occurred_at,category_id,subcategory_id,account_id,note,created_at,updated_at,version)
        SELECT ?,?,?,'INR',?,'APPROVED',?,?,?,?,?,?,?,?,1 WHERE ${gate}`).bind(id, user, value.amount, value.type, value.description, value.occurredAt, value.categoryId, value.subcategoryId, value.accountId, value.note, now, now, ...gateArgs());
      result = { id, ...value, currency: 'INR', reviewStatus: 'APPROVED', version: 1, updatedAt: now }; status = 201;
    } else {
      if (!Number.isSafeInteger(input.version) || input.version < 1) throw new InputError('Provide the current transaction version.');
      if (method === 'DELETE' && input.confirm !== true) throw new InputError('Explicit deletion confirmation is required.');
      const row = await db.prepare(selection + ' WHERE t.id = ? AND t.user_id = ?').bind(targetId, user).first<Row>();
      if (!row) return json({ error: 'Transaction not found.' }, 404);
      if (!plainTypes.includes(row.type) || await db.prepare('SELECT id FROM transaction_splits WHERE transaction_id = ? LIMIT 1').bind(targetId).first()) throw new InputError('Editing or deleting split expenses and transfers through chat is not supported.');
      if (row.version !== input.version) return json({ error: 'Transaction changed. Retrieve it again before approving.' }, 409);
      if (method === 'DELETE') {
        approved = await requireApproval(await approvalId());
        mutation = db.prepare(`DELETE FROM transactions WHERE id = ? AND user_id = ? AND version = ? AND ${gate}`).bind(targetId, user, input.version, ...gateArgs());
        result = { id: targetId, deleted: true }; status = 200;
      } else {
        const patch = changes(input);
        if (!Object.keys(patch).length) throw new InputError('Provide at least one transaction change.');
        const value = { ...transaction(row), ...patch };
        // Clearing or replacing a category does not silently retain a subcategory from another parent.
        if ('categoryId' in patch && !('subcategoryId' in patch) && patch.categoryId !== row.category_id) value.subcategoryId = null;
        await references(db, user, value);
        approved = await requireApproval(await approvalId());
        mutation = db.prepare(`UPDATE transactions SET amount = ?,description = ?,occurred_at = ?,category_id = ?,subcategory_id = ?,account_id = ?,note = ?,category_source = 'user',updated_at = ?,version = version + 1 WHERE id = ? AND user_id = ? AND version = ? AND ${gate}`)
          .bind(value.amount, value.description, value.occurredAt, value.categoryId, value.subcategoryId, value.accountId, value.note, now, targetId, user, input.version, ...gateArgs());
        result = { id: targetId, amount: value.amount, description: value.description, type: value.type, currency: value.currency, reviewStatus: value.reviewStatus, occurredAt: value.occurredAt, categoryId: value.categoryId, subcategoryId: value.subcategoryId, accountId: value.accountId, note: value.note, version: input.version + 1, updatedAt: now }; status = 200;
      }
    }
    // D1 batches are atomic. A retry cannot re-run a closed operation, even after the transaction is deleted.
    await db.batch([
      db.prepare('INSERT INTO agent_transaction_operations (user_id,operation_id,fingerprint,created_at) VALUES (?,?,?,?) ON CONFLICT(user_id,operation_id) DO NOTHING').bind(user, input.operationId, fingerprint, now),
      consumeStatement(db, approved!, user, input.operationId, approvalNow),
      mutation,
      db.prepare(`UPDATE agent_transaction_operations SET status = CASE WHEN changes() = 1 THEN ? ELSE 409 END,
        result = CASE WHEN changes() = 1 THEN ? ELSE ? END WHERE user_id = ? AND operation_id = ? AND fingerprint = ? AND status = 0`)
        .bind(status, JSON.stringify(result), JSON.stringify({ error: 'Transaction changed or approval expired. Retrieve it again before approving.' }), ...gateArgs().slice(0, 3)),
    ]);
    const stored = await db.prepare('SELECT fingerprint,status,result FROM agent_transaction_operations WHERE user_id = ? AND operation_id = ?').bind(user, input.operationId).first<Row>();
    return stored?.fingerprint === fingerprint ? json(JSON.parse(stored.result), stored.status) : json({ error: 'Operation ID was already used for another request.' }, 409);
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message }, error.status);
    if (error instanceof WriteApprovalError) return json({ error: 'Confirm this change in ExpensePilot before it can be saved.' }, 403);
    console.error('Shared agent business operation failed');
    return json({ error: 'Transaction operation failed.' }, 500);
  }
}
