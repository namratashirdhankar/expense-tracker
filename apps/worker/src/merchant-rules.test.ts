import { beforeEach, describe, expect, it } from 'vitest';
import app from './app-main';
import { applyRuleToOthers, ensureMerchantKeys, findRule, learnFromCategoryChange, listRules, merchantRulesRequest, previewOthers } from './merchant-rules';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

// Real migrations on in-memory SQLite with foreign keys on (see test-sqlite-d1.ts).
let sqlite: Sqlite;
let db: D1Database;
const ts = '2026-11-01T10:00:00.000Z';

function tx(id: string, user: string, merchant: string | null, opts: { type?: string; status?: string; category?: string | null; sub?: string | null; description?: string } = {}) {
  sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,occurred_at,category_id,subcategory_id,created_at,updated_at)
    VALUES (?,?,100,'INR',?,?,?,?,?,?,?,?,?)`).run(id, user, opts.type || 'EXPENSE', opts.status || 'PENDING', opts.description ?? merchant ?? 'x', merchant,
    ts, opts.category === undefined ? 'food' : opts.category, opts.sub ?? null, ts, ts);
}
const row = (id: string) => sqlite.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as any;
const txRow = (id: string) => ({ ...row(id) });

beforeEach(() => {
  sqlite = migratedSqlite();
  db = d1(sqlite);
  sqlite.exec(`
    INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com'),('u2','Two','u2@example.com');
    INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z');
    INSERT INTO categories (id,user_id,name,kind) VALUES ('food','u1','Food','expense'),('travel','u1','Travel','expense'),
      ('salary','u1','Salary','income'),('old','u1','Old','expense'),('u2food','u2','Food','expense');
    UPDATE categories SET archived = 1 WHERE id = 'old';
    INSERT INTO subcategories (id,category_id,name) VALUES ('cab','travel','Cab'),('dining','food','Dining');
  `);
});

describe('merchant rules (real migrations, foreign keys on)', () => {
  it('upserts one rule per user and merchant key, keeping the latest category', async () => {
    tx('a', 'u1', 'UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl');
    await learnFromCategoryChange(db, 'u1', txRow('a'), 'travel', 'cab');
    const second = await learnFromCategoryChange(db, 'u1', txRow('a'), 'food', null);
    const rules = await listRules(db, 'u1');
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ id: second!.id, merchantKey: 'zomato', merchantName: 'Zomato', category: { id: 'food' }, subcategory: null });
    expect(row('a').merchant_key).toBe('zomato');
    expect(row('a').merchant).toBe('UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl'); // never rewritten
    expect(await listRules(db, 'u2')).toEqual([]);
  });

  it('pre-fills only matching types, active categories and the same user', async () => {
    tx('a', 'u1', 'Swiggy');
    await learnFromCategoryChange(db, 'u1', txRow('a'), 'travel', 'cab');
    expect(await findRule(db, 'u1', 'swiggy', 'EXPENSE')).toMatchObject({ categoryId: 'travel', subcategoryId: 'cab' });
    expect(await findRule(db, 'u1', 'swiggy', 'FRIEND_EXPENSE')).toMatchObject({ categoryId: 'travel' });
    expect(await findRule(db, 'u1', 'swiggy', 'INCOME')).toBeNull(); // a refund is not "Travel"
    expect(await findRule(db, 'u1', 'swiggy', 'TRANSFER')).toBeNull();
    expect(await findRule(db, 'u2', 'swiggy', 'EXPENSE')).toBeNull();
    expect(await findRule(db, 'u1', 'zomato', 'EXPENSE')).toBeNull();
    expect(await findRule(db, 'u1', '', 'EXPENSE')).toBeNull();
    sqlite.exec("UPDATE merchant_rules SET category_id = 'old', subcategory_id = NULL");
    expect(await findRule(db, 'u1', 'swiggy', 'EXPENSE')).toBeNull(); // archived category
  });

  it('a "both" category pre-fills income as well as spending; an expense category never pre-fills income', async () => {
    tx('a', 'u1', 'Swiggy');
    await learnFromCategoryChange(db, 'u1', txRow('a'), 'travel', 'cab');
    expect(await findRule(db, 'u1', 'swiggy', 'INCOME')).toBeNull();
    sqlite.exec("UPDATE categories SET kind = 'both' WHERE id = 'travel'");
    expect(await findRule(db, 'u1', 'swiggy', 'INCOME')).toMatchObject({ categoryId: 'travel', subcategoryId: 'cab' });
    expect(await findRule(db, 'u1', 'swiggy', 'EXPENSE')).toMatchObject({ categoryId: 'travel' });
    expect(await findRule(db, 'u1', 'swiggy', 'TRANSFER')).toBeNull();
    sqlite.exec("UPDATE categories SET kind = 'expense' WHERE id = 'travel'");
    expect(await findRule(db, 'u1', 'swiggy', 'INCOME')).toBeNull();
  });
  it('previews and applies to other pending and approved transactions of the merchant only', async () => {
    tx('a', 'u1', 'ZOMATO');
    tx('b', 'u1', 'UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl', { status: 'PENDING' });
    tx('c', 'u1', 'POS 4242 ZOMATO BANGALORE', { status: 'APPROVED' });
    tx('d', 'u1', 'Zomato', { status: 'APPROVED', category: 'travel', sub: 'cab' }); // already matches the rule
    tx('e', 'u1', 'Zomato', { type: 'INCOME', status: 'APPROVED', category: 'salary' }); // refund: other kind
    tx('f', 'u1', 'Swiggy');
    tx('g', 'u2', 'Zomato', { category: 'u2food' });
    tx('h', 'u1', null, { description: 'Zomato' }); // manual entry: description is the merchant
    const learned = await learnFromCategoryChange(db, 'u1', txRow('a'), 'travel', 'cab');
    sqlite.prepare("UPDATE transactions SET category_id = 'travel', subcategory_id = 'cab' WHERE id = 'a'").run();
    expect(await previewOthers(db, 'u1', learned!.id)).toEqual({ count: 3, pending: 2, approved: 1 });

    expect(await applyRuleToOthers(db, 'u1', learned!.id)).toEqual({ updated: 3, applicationId: expect.any(String) });
    for (const id of ['b', 'c', 'h']) expect(row(id)).toMatchObject({ category_id: 'travel', subcategory_id: 'cab', category_source: 'rule' });
    expect(row('b').review_status).toBe('PENDING'); // never auto-approved
    expect(row('c').review_status).toBe('APPROVED');
    expect(row('e').category_id).toBe('salary');
    expect(row('f').category_id).toBe('food');
    expect(row('g').category_id).toBe('u2food');
    expect(row('b').merchant).toBe('UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl');
    expect(await previewOthers(db, 'u1', learned!.id)).toEqual({ count: 0, pending: 0, approved: 0 });
    expect(await previewOthers(db, 'u2', learned!.id)).toBeNull(); // not your rule
    expect(await applyRuleToOthers(db, 'u2', learned!.id)).toBeNull();
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('backfills merchant keys lazily without touching other columns', async () => {
    tx('a', 'u1', 'UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl');
    tx('b', 'u1', null, { description: '' });
    expect(await ensureMerchantKeys(db, 'u1')).toBe(2);
    expect(row('a')).toMatchObject({ merchant_key: 'zomato', merchant: 'UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl', merchant_raw: null });
    expect(row('b').merchant_key).toBe('');
    expect(await ensureMerchantKeys(db, 'u1')).toBe(0);
  });

  it('deletes only the owner\'s rule', async () => {
    tx('a', 'u1', 'Zomato');
    const rule = await learnFromCategoryChange(db, 'u1', txRow('a'), 'travel', null);
    const del = (user: string) => merchantRulesRequest(new Request(`https://x/merchant-rules/${rule!.id}`, { method: 'DELETE' }), db, user);
    expect((await del('u2')).status).toBe(404);
    expect((await del('u1')).status).toBe(200);
    expect((await del('u1')).status).toBe(404);
    expect(await listRules(db, 'u1')).toEqual([]);
  });

  it('removes rules with their category and keeps them valid when a subcategory goes away', async () => {
    tx('a', 'u1', 'Zomato');
    await learnFromCategoryChange(db, 'u1', txRow('a'), 'travel', 'cab');
    sqlite.exec("UPDATE transactions SET subcategory_id = NULL; DELETE FROM subcategories WHERE id = 'cab'");
    expect((await listRules(db, 'u1'))[0].subcategory).toBeNull();
    sqlite.exec("UPDATE transactions SET category_id = 'food'; DELETE FROM categories WHERE id = 'travel'");
    expect(await listRules(db, 'u1')).toEqual([]);
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});

describe('merchant rules through the Worker routes', () => {
  const env = () => ({ DB: db }) as any;
  const call = (method: string, path: string, body?: unknown, session: string | null = 's1') => app.fetch(new Request('https://app.example' + path, {
    method, headers: { 'content-type': 'application/json', ...(session ? { cookie: `ep_session=${session}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env());

  it('requires a session for every rules endpoint', async () => {
    for (const [method, path] of [['GET', '/merchant-rules'], ['DELETE', '/merchant-rules/x'], ['GET', '/merchant-rules/x/apply'], ['POST', '/merchant-rules/x/apply']]) {
      const res = await call(method, path, undefined, null);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'Authentication required' });
    }
  });

  it('recategorize → rule → apply to others → new entry pre-filled and PENDING → explicit category wins → delete', async () => {
    tx('a', 'u1', 'UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl');
    tx('b', 'u1', 'ZOMATO', { status: 'APPROVED' });

    const patch = await call('PATCH', '/review/a/category', { categoryId: 'travel', subcategoryId: 'cab' });
    const patched: any = await patch.json();
    expect(patched).toMatchObject({ ok: true, rule: { merchantKey: 'zomato', merchantName: 'Zomato', others: { count: 1, pending: 0, approved: 1 } } });
    expect(row('a').category_source).toBe('user');

    expect(await (await call('GET', `/merchant-rules/${patched.rule.id}/apply`)).json()).toEqual({ count: 1, pending: 0, approved: 1 });
    expect(await (await call('POST', `/merchant-rules/${patched.rule.id}/apply`)).json()).toEqual({ ok: true, updated: 1, applicationId: expect.any(String) });
    expect(row('b')).toMatchObject({ category_id: 'travel', subcategory_id: 'cab', review_status: 'APPROVED' });

    const created: any = await (await call('POST', '/transactions', { amount: 300, description: 'Dinner', merchant: 'POS 4242 ZOMATO BANGALORE', type: 'EXPENSE' })).json();
    expect(created).toMatchObject({ reviewStatus: 'PENDING', merchant: 'Zomato', merchantRaw: 'POS 4242 ZOMATO BANGALORE', categorySource: 'rule', category: { id: 'travel' }, subcategory: { id: 'cab' } });

    const explicit: any = await (await call('POST', '/transactions', { amount: 300, description: 'Zomato', type: 'EXPENSE', categoryId: 'food' })).json();
    expect(explicit).toMatchObject({ reviewStatus: 'APPROVED', categorySource: null, category: { id: 'food' } });

    const noRule: any = await (await call('POST', '/transactions', { amount: 50, description: 'Chai', type: 'EXPENSE' })).json();
    expect(noRule).toMatchObject({ reviewStatus: 'APPROVED', category: null });

    // Approving the rule's category unchanged does not create or alter rules.
    expect(await (await call('PATCH', `/review/${created.id}/approve`, { categoryId: 'travel', subcategoryId: 'cab' })).json()).toMatchObject({ ok: true, rule: null });

    expect((await call('DELETE', `/merchant-rules/${patched.rule.id}`)).status).toBe(200);
    expect(await (await call('GET', '/merchant-rules')).json()).toEqual([]);
    const afterDelete: any = await (await call('POST', '/transactions', { amount: 300, description: 'Dinner', merchant: 'ZOMATO', type: 'EXPENSE' })).json();
    expect(afterDelete).toMatchObject({ reviewStatus: 'APPROVED', category: null });
  });

  it('learns from approving with a different category', async () => {
    tx('a', 'u1', 'Swiggy');
    const res: any = await (await call('PATCH', '/review/a/approve', { categoryId: 'travel' })).json();
    expect(res).toMatchObject({ ok: true, reviewStatus: 'APPROVED', rule: { merchantKey: 'swiggy', others: { count: 0 } } });
    expect(await findRule(db, 'u1', 'swiggy', 'EXPENSE')).toMatchObject({ categoryId: 'travel', subcategoryId: null });
  });

  it('rejects a subcategory from another category and does not create a rule', async () => {
    tx('a', 'u1', 'Swiggy');
    expect((await call('PATCH', '/review/a/category', { categoryId: 'food', subcategoryId: 'cab' })).status).toBe(400);
    expect((await call('PATCH', '/review/a/category', { categoryId: 'u2food' })).status).toBe(404);
    expect(await listRules(db, 'u1')).toEqual([]);
  });
});
