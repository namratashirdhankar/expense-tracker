import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { agentToolsRequest, verifyAgentToken } from './agent-tools';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';
import { APPROVAL_TTL_MS, mintWriteApproval, type WriteTool } from './write-approvals';

const secret = 'test-delegation-secret-with-at-least-32-characters';
const timestamp = '2026-12-07T08:00:00.000Z';
let sqlite: Sqlite, db: D1Database;
const encode = (value: string | Uint8Array) => btoa(typeof value === 'string' ? value : String.fromCharCode(...value)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
async function token(user = 'u1', claims: Record<string, unknown> = {}, keySecret = secret) {
  const now = Math.floor(Date.now() / 1000);
  const head = encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = encode(JSON.stringify({ sub: user, iss: 'expensepilot', aud: 'expensepilot-agent', iat: now, exp: now + 300, ...claims }));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(keySecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return head + '.' + body + '.' + encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(head + '.' + body))));
}
function op(n = 1) { return n.toString(16).padStart(64, '0'); }
// Writes need a user-confirmed approval for the exact arguments. By default each write gets one, as the Worker mints
// it after the user taps Confirm; pass approval = false to test the write without one.
const toolFor: Record<string, WriteTool> = { POST: 'create_transaction', PATCH: 'update_transaction', DELETE: 'delete_transaction' };
async function approve(tool: WriteTool, args: Record<string, unknown>, user = 'u1', now = Date.now()) {
  return mintWriteApproval(db, user, 'conversation-1', 'call-' + crypto.randomUUID(), tool, args, now);
}
async function request(path: string, method = 'GET', body?: unknown, user = 'u1', approval = true) {
  if (approval && method !== 'GET' && body && typeof body === 'object') {
    const id = path.split('/')[1];
    const { operationId, confirm, ...fields } = body as Record<string, unknown>;
    await approve(toolFor[method], { ...(id ? { id } : {}), ...fields }, user);
  }
  return agentToolsRequest(new Request('https://expenses.test/agent/tools/' + path, { method, headers: { authorization: 'Bearer ' + await token(user), 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), { DB: db, AGENT_SHARED_SECRET: secret });
}
const create = (overrides: Record<string, unknown> = {}) => ({ operationId: op(), amount: 123.45, description: 'Lunch', type: 'EXPENSE', occurredAt: timestamp, categoryId: 'food', subcategoryId: 'dining', accountId: 'cash', ...overrides });
function transaction(id = 'tx', user = 'u1', type = 'EXPENSE', total = 100, status = 'APPROVED') {
  sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,type,review_status,description,occurred_at,category_id,created_at,updated_at) VALUES (?,?,?,?,?,'Lunch',?,?,?,?)`).run(id, user, total, type, status, timestamp, user === 'u1' ? 'food' : 'otherfood', timestamp, timestamp);
}
beforeEach(() => {
  sqlite = migratedSqlite(); db = d1(sqlite);
  sqlite.exec(`INSERT INTO users (id,name,email) VALUES ('u1','One','one@example.com'),('u2','Two','two@example.com');
    INSERT INTO categories (id,user_id,name,kind) VALUES ('food','u1','Food','expense'),('travel','u1','Travel','expense'),('salary','u1','Salary','income'),('otherfood','u2','Food','expense'),('old','u1','Old','expense');
    UPDATE categories SET archived = 1 WHERE id = 'old';
    INSERT INTO subcategories (id,category_id,name) VALUES ('dining','food','Dining'),('cab','travel','Cab');
    INSERT INTO accounts (id,user_id,name,type) VALUES ('cash','u1','Cash','cash'),('othercash','u2','Cash','cash');
    INSERT INTO friends (id,user_id,name) VALUES ('friend','u1','Friend');`);
});
afterEach(() => sqlite.close());

describe('shared-agent business APIs (real SQLite/D1 migrations)', () => {
  it('validates HMAC signatures, audience, identity and a short token lifetime', async () => {
    const now = Math.floor(Date.now() / 1000);
    expect(await verifyAgentToken(await token(), secret)).toBe('u1');
    for (const claims of [{ exp: now - 1 }, { iat: now + 30, exp: now + 300 }, { exp: now + 301 }, { aud: 'medical' }, { iss: 'elsewhere' }, { sub: '' }, { sub: '../../u1' }]) expect(await verifyAgentToken(await token('u1', claims), secret)).toBeNull();
    expect(await verifyAgentToken(await token('u1', {}, secret + 'x'), secret)).toBeNull();
    expect(await verifyAgentToken('not.a.token', secret)).toBeNull();
    const response = await agentToolsRequest(new Request('https://expenses.test/agent/tools/bootstrap', { headers: { cookie: 'ep_session=s1' } }), { DB: db, AGENT_SHARED_SECRET: secret });
    expect(response.status).toBe(401);
    expect((await request('bootstrap', 'GET', undefined, 'missing')).status).toBe(401);
  });
  it('lists only active owned bootstrap data and scoped transactions', async () => {
    transaction('mine'); transaction('theirs', 'u2');
    const bootstrap = await (await request('bootstrap')).json() as any;
    expect(bootstrap.categories.map((c: any) => c.id).sort()).toEqual(['food', 'salary', 'travel']);
    expect(bootstrap.categories.find((c: any) => c.id === 'food').subcategories).toEqual([{ id: 'dining', name: 'Dining' }]);
    expect(bootstrap.accounts).toHaveLength(1);
    const list = await (await request('transactions?query=Lunch&fromDate=2026-12-07&toDate=2026-12-07&limit=1&offset=0')).json() as any;
    expect(list).toMatchObject({ total: 1, transactions: [{ id: 'mine', version: 1, categoryId: 'food' }] });
    expect(list.transactions[0]).not.toHaveProperty('user_id');
    expect((await request('transactions/theirs')).status).toBe(404);
    expect((await request('transactions?limit=101')).status).toBe(400);
    expect((await request('transactions?fromDate=2026-02-30')).status).toBe(400);
  });
  it('creates once, returns the original receipt on exact retries and rejects changed payloads', async () => {
    const first = await request('transactions', 'POST', create());
    expect(first.status).toBe(201);
    const saved = await first.json() as any;
    const again = await request('transactions', 'POST', create());
    expect(again.status).toBe(201); expect(await again.json()).toEqual(saved);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?').get('u1')).toEqual({ n: 1 });
    expect((await request('transactions', 'POST', create({ amount: 12 }))).status).toBe(409);
    const del = await request('transactions/' + saved.id, 'DELETE', { version: 1, operationId: op(2), confirm: true });
    expect(del.status).toBe(200);
    expect(await (await request('transactions', 'POST', create())).json()).toEqual(saved);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM transactions WHERE user_id = ?').get('u1')).toEqual({ n: 0 });
  });
  it('accepts concurrent duplicate creates exactly once', async () => {
    const responses = await Promise.all([request('transactions', 'POST', create()), request('transactions', 'POST', create())]);
    const bodies = await Promise.all(responses.map(response => response.json()));
    expect(responses.map(response => response.status)).toEqual([201, 201]);
    expect(bodies[0]).toEqual(bodies[1]);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM transactions').get()).toEqual({ n: 1 });
  });
  it('validates strict input, money, dates and owned category/account references', async () => {
    for (const overrides of [{ amount: 0 }, { amount: 1.001 }, { amount: '12' }, { amount: 1e10 }, { description: '' }, { occurredAt: '2026-02-30T00:00:00Z' }, { occurredAt: 'yesterday' }, { userId: 'u2' }, { type: 'TRANSFER' }, { categoryId: 'otherfood' }, { accountId: 'othercash' }, { subcategoryId: 'cab' }, { categoryId: 'old' }, { categoryId: 'salary', subcategoryId: null }, { operationId: 'made-up' }]) {
      const response = await request('transactions', 'POST', create(overrides));
      expect(response.status, JSON.stringify(overrides)).toBeGreaterThanOrEqual(400);
    }
    expect((await request('transactions', 'POST', null)).status).toBe(400);
    expect((await request('transactions', 'POST', [])).status).toBe(400);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM transactions').get()).toEqual({ n: 0 });
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM agent_transaction_operations').get()).toEqual({ n: 0 });
  });
  it('updates exact current versions once and clears an incompatible old subcategory', async () => {
    const saved = await (await request('transactions', 'POST', create())).json() as any;
    const change = { version: 1, operationId: op(2), amount: 150, categoryId: 'travel' };
    const response = await request('transactions/' + saved.id, 'PATCH', change);
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ amount: 150, version: 2, categoryId: 'travel', subcategoryId: null });
    expect((await request('transactions/' + saved.id, 'PATCH', change)).status).toBe(200);
    expect((await request('transactions/' + saved.id, 'PATCH', { ...change, operationId: op(3) })).status).toBe(409);
    expect(sqlite.prepare('SELECT amount,version FROM transactions WHERE id = ?').get(saved.id)).toEqual({ amount: 150, version: 2 });
    expect((await request('transactions/' + saved.id, 'PATCH', { version: 2, operationId: op(3) })).status).toBe(400);
  });
  it('rejects concurrent edits based on the same version without losing either receipt', async () => {
    transaction();
    const responses = await Promise.all([request('transactions/tx', 'PATCH', { version: 1, operationId: op(1), amount: 120 }), request('transactions/tx', 'PATCH', { version: 1, operationId: op(2), amount: 130 })]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    expect(sqlite.prepare('SELECT version FROM transactions WHERE id = ?').get('tx')).toEqual({ version: 2 });
  });
  it('invalidates pending changes when any existing writer modifies the transaction', async () => {
    transaction();
    sqlite.exec("UPDATE transactions SET description = 'Manually edited' WHERE id = 'tx'");
    expect(sqlite.prepare('SELECT version FROM transactions WHERE id = ?').get('tx')).toEqual({ version: 2 });
    expect((await request('transactions/tx', 'DELETE', { version: 1, operationId: op(), confirm: true })).status).toBe(409);
    expect((await request('transactions/tx')).status).toBe(200);
  });
  it('requires explicit deletion confirmation and never mutates another owner', async () => {
    transaction(); transaction('theirs', 'u2');
    for (const confirm of [undefined, false, 'true', 1]) expect((await request('transactions/tx', 'DELETE', { version: 1, operationId: op(), confirm })).status).toBe(400);
    expect((await request('transactions/theirs', 'PATCH', { version: 1, operationId: op(), amount: 12 })).status).toBe(404);
    expect((await request('transactions/theirs', 'DELETE', { version: 1, operationId: op(), confirm: true })).status).toBe(404);
    const change = { version: 1, operationId: op(), confirm: true };
    expect((await request('transactions/tx', 'DELETE', change)).status).toBe(200);
    expect(await (await request('transactions/tx', 'DELETE', change)).json()).toEqual({ id: 'tx', deleted: true });
    expect((await request('transactions/tx')).status).toBe(404);
    expect((await request('transactions/theirs', 'GET', undefined, 'u2')).status).toBe(200);
  });
  it('keeps Gmail deduplication records when an imported transaction is deleted', async () => {
    transaction();
    sqlite.exec("INSERT INTO imported_messages (id,user_id,provider_message_id,transaction_id,dedupe_key) VALUES ('import','u1','gmail-123','tx','bank-key')");
    expect((await request('transactions/tx', 'DELETE', { version: 1, operationId: op(), confirm: true })).status).toBe(200);
    expect(sqlite.prepare("SELECT provider_message_id,transaction_id,dedupe_key FROM imported_messages WHERE id='import'").get()).toEqual({ provider_message_id: 'gmail-123', transaction_id: null, dedupe_key: 'bank-key' });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
  it('rejects mutation of split expenses or transfers without affecting their rows', async () => {
    transaction('shared', 'u1', 'FRIEND_EXPENSE', 300);
    transaction('transfer', 'u1', 'TRANSFER', 900);
    transaction('odd');
    sqlite.exec("INSERT INTO transaction_splits (id,transaction_id,label,amount,is_user) VALUES ('split','odd','Me',100,1)");
    for (const id of ['shared', 'transfer', 'odd']) {
      expect((await request('transactions/' + id, 'DELETE', { version: 1, operationId: op(), confirm: true })).status).toBe(400);
      expect((await request('transactions/' + id, 'PATCH', { version: 1, operationId: op(), amount: 20 })).status).toBe(400);
    }
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM transactions').get()).toEqual({ n: 3 });
  });
  it('uses the Asia/Kolkata calendar even for imported timestamps with explicit offsets', async () => {
    transaction('early', 'u1', 'EXPENSE', 10);
    transaction('before', 'u1', 'EXPENSE', 20);
    transaction('late', 'u1', 'EXPENSE', 30);
    transaction('after', 'u1', 'EXPENSE', 40);
    sqlite.exec("UPDATE transactions SET occurred_at = '2026-12-07T00:15:00+05:30' WHERE id = 'early'; UPDATE transactions SET occurred_at = '2026-12-06T18:29:59Z' WHERE id = 'before'; UPDATE transactions SET occurred_at = '2026-12-07T18:29:59Z' WHERE id = 'late'; UPDATE transactions SET occurred_at = '2026-12-08T00:00:00+05:30' WHERE id = 'after'");
    expect(await (await request('summary?fromDate=2026-12-07&toDate=2026-12-07')).json()).toMatchObject({ expenses: 40, count: 2, timezone: 'Asia/Kolkata' });
    expect(await (await request('transactions?fromDate=2026-12-07&toDate=2026-12-07')).json()).toMatchObject({ total: 2 });
  });
  it('computes approved spending from personal split shares and excludes other owners, transfers and pending items', async () => {
    transaction('expense', 'u1', 'EXPENSE', 100);
    transaction('income', 'u1', 'INCOME', 1000);
    transaction('investment', 'u1', 'INVESTMENT', 200);
    transaction('shared', 'u1', 'FRIEND_EXPENSE', 300);
    transaction('transfer', 'u1', 'TRANSFER', 900);
    transaction('pending', 'u1', 'EXPENSE', 999, 'PENDING');
    transaction('other', 'u2', 'EXPENSE', 999);
    sqlite.exec("INSERT INTO transaction_splits (id,transaction_id,label,amount,is_user) VALUES ('split','shared','Me',75,1),('split-friend','shared','Friend',225,0)");
    const summary = await (await request('summary?fromDate=2026-12-07&toDate=2026-12-07')).json();
    expect(summary).toEqual({ fromDate: '2026-12-07', toDate: '2026-12-07', timezone: 'Asia/Kolkata', currency: 'INR', count: 4, income: 1000, investments: 200, expenses: 175, savings: 625 });
    expect((await request('summary')).status).toBe(400);
    expect((await request('summary?fromDate=2026-12-08&toDate=2026-12-07')).status).toBe(400);
  });
  it('sorts imported timestamps chronologically across different timezone offsets', async () => {
    transaction('older'); transaction('newer');
    sqlite.exec("UPDATE transactions SET occurred_at='2026-12-07T00:15:00+05:30' WHERE id='older'; UPDATE transactions SET occurred_at='2026-12-06T23:00:00Z' WHERE id='newer'");
    const list = await (await request('transactions?limit=1')).json() as any;
    expect(list.transactions.map((item: any) => item.id)).toEqual(['newer']);
  });
});

describe('confirmed write approvals', () => {
  const count = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE description = 'Lunch'").get() as { n: number }).n;
  it('requires a confirmed approval for create, update and delete', async () => {
    transaction('mine');
    expect((await request('transactions', 'POST', create(), 'u1', false)).status).toBe(403);
    expect((await request('transactions/mine', 'PATCH', { version: 1, amount: 50, operationId: op(2) }, 'u1', false)).status).toBe(403);
    expect((await request('transactions/mine', 'DELETE', { version: 1, confirm: true, operationId: op(3) }, 'u1', false)).status).toBe(403);
    expect(count()).toBe(1);
    expect(sqlite.prepare("SELECT amount FROM transactions WHERE id = 'mine'").get()).toEqual({ amount: 100 });
  });
  it('rejects an approval that was never minted for this operation (forged)', async () => {
    const response = await request('transactions', 'POST', create(), 'u1', false);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Confirm this change in ExpensePilot before it can be saved.' });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM agent_transaction_operations").get()).toEqual({ n: 0 });
  });
  it('rejects expired approvals', async () => {
    await approve('create_transaction', { amount: 123.45, description: 'Lunch', type: 'EXPENSE', occurredAt: timestamp, categoryId: 'food', subcategoryId: 'dining', accountId: 'cash' }, 'u1', Date.now() - APPROVAL_TTL_MS - 1000);
    expect((await request('transactions', 'POST', create(), 'u1', false)).status).toBe(403);
    expect(count()).toBe(0);
  });
  it('rejects approvals for other arguments', async () => {
    await approve('create_transaction', { amount: 100, description: 'Lunch', type: 'EXPENSE', occurredAt: timestamp, categoryId: 'food', subcategoryId: 'dining', accountId: 'cash' });
    expect((await request('transactions', 'POST', create(), 'u1', false)).status).toBe(403);
    expect(count()).toBe(0);
  });
  it('rejects an approval for a different tool', async () => {
    transaction('mine');
    await approve('update_transaction', { id: 'mine', version: 1, amount: 50 });
    expect((await request('transactions', 'POST', create({ amount: 50 }), 'u1', false)).status).toBe(403);
    expect((await request('transactions/mine', 'DELETE', { version: 1, confirm: true, operationId: op(4) }, 'u1', false)).status).toBe(403);
    expect(sqlite.prepare("SELECT amount FROM transactions WHERE id = 'mine'").get()).toEqual({ amount: 100 });
  });
  it("rejects another user's approval", async () => {
    await approve('create_transaction', { amount: 123.45, description: 'Lunch', type: 'EXPENSE', occurredAt: timestamp, categoryId: 'food', subcategoryId: 'dining', accountId: 'cash' }, 'u2');
    expect((await request('transactions', 'POST', create(), 'u1', false)).status).toBe(403);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = 'u2'").get()).toEqual({ n: 0 });
  });
  it('lets an approved write succeed once and rejects its replay', async () => {
    await approve('create_transaction', { amount: 123.45, description: 'Lunch', type: 'EXPENSE', occurredAt: timestamp, categoryId: 'food', subcategoryId: 'dining', accountId: 'cash' });
    const first = await request('transactions', 'POST', create(), 'u1', false);
    expect(first.status).toBe(201);
    const id = (await first.json() as any).id;
    // An exact retry of the same operation returns the original receipt, not a second write.
    expect((await (await request('transactions', 'POST', create(), 'u1', false)).json() as any).id).toBe(id);
    expect(count()).toBe(1);
    // A new operation reusing the consumed approval is rejected.
    expect((await request('transactions', 'POST', create({ operationId: op(9) }), 'u1', false)).status).toBe(403);
    expect(count()).toBe(1);
  });
  it('consumes an update approval once and rejects a replay that would change the transaction again', async () => {
    transaction('mine');
    await approve('update_transaction', { id: 'mine', version: 1, amount: 50 });
    expect((await request('transactions/mine', 'PATCH', { version: 1, amount: 50, operationId: op(5) }, 'u1', false)).status).toBe(200);
    expect((await request('transactions/mine', 'PATCH', { version: 2, amount: 60, operationId: op(6) }, 'u1', false)).status).toBe(403);
    expect(sqlite.prepare("SELECT amount FROM transactions WHERE id = 'mine'").get()).toEqual({ amount: 50 });
  });
  it('does not require approval for reads', async () => {
    transaction('mine');
    expect((await request('transactions/mine')).status).toBe(200);
  });
});

