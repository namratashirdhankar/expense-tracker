import { beforeEach, describe, expect, it } from 'vitest';
import app from './app-main';
import {
  applyRuleToOthers, cleanupRuleApplications, learnFromCategoryChange, matchRule, undoRuleApplication, UNDO_WINDOW_MS,
} from './merchant-rules';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

// "Auto (from your rules)" matching and undo for "Apply to others", on real migrations with foreign keys on.
let sqlite: Sqlite;
let db: D1Database;
const ts = '2026-11-01T10:00:00.000Z';

function tx(id: string, user: string, merchant: string, opts: { type?: string; status?: string; category?: string | null; sub?: string | null; source?: string | null } = {}) {
  sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,occurred_at,category_id,subcategory_id,category_source,created_at,updated_at)
    VALUES (?,?,100,'INR',?,?,?,?,?,?,?,?,?,?)`).run(id, user, opts.type || 'EXPENSE', opts.status || 'PENDING', merchant, merchant, ts,
    opts.category === undefined ? 'food' : opts.category, opts.sub ?? null, opts.source ?? null, ts, ts);
}
const row = (id: string) => sqlite.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as any;
const cat = (id: string) => { const r = row(id); return { category_id: r.category_id, subcategory_id: r.subcategory_id, category_source: r.category_source, review_status: r.review_status }; };

beforeEach(() => {
  sqlite = migratedSqlite();
  db = d1(sqlite);
  sqlite.exec(`
    INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com'),('u2','Two','u2@example.com');
    INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z'),('s2','u2','2099-01-01T00:00:00Z');
    INSERT INTO categories (id,user_id,name,icon,kind) VALUES ('food','u1','Food','🍔','expense'),('travel','u1','Travel','✈️','expense'),
      ('shop','u1','Shopping',NULL,'expense'),('salary','u1','Salary',NULL,'income'),('u2food','u2','Food',NULL,'expense');
    INSERT INTO subcategories (id,category_id,name) VALUES ('cab','travel','Cab'),('dining','food','Dining'),('delivery','food','Delivery');
  `);
});

/** Rule Zomato → Travel/Cab learned from 'a'; others: b (pending, Food/Dining, user), c (approved, uncategorized), d (approved, Shopping, rule). */
async function seedApplied() {
  tx('a', 'u1', 'UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl', { category: 'travel', sub: 'cab', source: 'user' });
  tx('b', 'u1', 'ZOMATO', { category: 'food', sub: 'dining', source: 'user' });
  tx('c', 'u1', 'POS 4242 ZOMATO BANGALORE', { status: 'APPROVED', category: null });
  tx('d', 'u1', 'Zomato', { status: 'APPROVED', category: 'shop', source: 'rule' });
  tx('e', 'u1', 'Swiggy');
  tx('f', 'u2', 'Zomato', { category: 'u2food' });
  const rule = await learnFromCategoryChange(db, 'u1', row('a'), 'travel', 'cab');
  const before = { b: cat('b'), c: cat('c'), d: cat('d'), e: cat('e'), f: cat('f') };
  return { rule: rule!, before };
}

describe('Add form auto-category match', () => {
  it('matches with the same normalizer as POST /transactions, per type, active category and user', async () => {
    tx('a', 'u1', 'Zomato');
    await learnFromCategoryChange(db, 'u1', row('a'), 'food', 'dining');
    const expected = { ruleId: expect.any(String), merchantName: 'Zomato', category: { id: 'food', name: 'Food', icon: '🍔' }, subcategory: { id: 'dining', name: 'Dining' } };
    expect(await matchRule(db, 'u1', 'UPI/DR/412345678901/ZOMATO/YESB/zomato@ybl')).toEqual({ merchantKey: 'zomato', match: expected });
    expect((await matchRule(db, 'u1', 'POS 4242 ZOMATO BANGALORE', 'expense')).match).toEqual(expected);
    expect((await matchRule(db, 'u1', 'zomato', 'INVESTMENT')).match).toEqual(expected);
    expect((await matchRule(db, 'u1', 'Zomato', 'INCOME')).match).toBeNull(); // expense rule never categorizes income
    expect((await matchRule(db, 'u1', 'Zomato', 'TRANSFER')).match).toBeNull();
    expect((await matchRule(db, 'u1', 'Swiggy')).match).toBeNull();
    expect((await matchRule(db, 'u1', '')).match).toBeNull();
    expect((await matchRule(db, 'u2', 'Zomato')).match).toBeNull();
    sqlite.exec("UPDATE categories SET archived = 1 WHERE id = 'food'");
    expect((await matchRule(db, 'u1', 'Zomato')).match).toBeNull();
  });
});

describe('undo "apply to others"', () => {
  it('apply → undo restores every affected row exactly and leaves the rule and review status alone', async () => {
    const { rule, before } = await seedApplied();
    const applied = await applyRuleToOthers(db, 'u1', rule.id);
    expect(applied).toEqual({ updated: 3, applicationId: expect.any(String) });
    for (const id of ['b', 'c', 'd']) expect(row(id)).toMatchObject({ category_id: 'travel', subcategory_id: 'cab', category_source: 'rule' });

    expect(await undoRuleApplication(db, 'u1', applied!.applicationId!)).toEqual({ status: 'ok', restored: 3, skipped: 0, alreadyUndone: false });
    expect({ b: cat('b'), c: cat('c'), d: cat('d'), e: cat('e'), f: cat('f') }).toEqual(before);
    expect(row('a')).toMatchObject({ category_id: 'travel', subcategory_id: 'cab', category_source: 'user' });
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM merchant_rules').get()).toEqual({ n: 1 });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('counts affected rows, not D1 meta.changes inflated by the transactions_bump_version trigger', async () => {
    // Like D1, the test adapter's meta.changes includes trigger-made changes: one UPDATE row reports 2.
    tx('z', 'u1', 'Other');
    expect((await db.prepare("UPDATE transactions SET note = 'x' WHERE id = 'z'").run()).meta.changes).toBe(2);
    expect(row('z').version).toBe(2);

    const { rule } = await seedApplied();
    const applied = await applyRuleToOthers(db, 'u1', rule.id);
    expect(applied!.updated).toBe(3);
    expect(sqlite.prepare('SELECT updated_count FROM merchant_rule_applications').get()).toEqual({ updated_count: 3 });
    expect(await undoRuleApplication(db, 'u1', applied!.applicationId!)).toEqual({ status: 'ok', restored: 3, skipped: 0, alreadyUndone: false });
  });

  it('is idempotent: a second undo restores nothing more and reports the first result', async () => {
    const { rule } = await seedApplied();
    const { applicationId } = (await applyRuleToOthers(db, 'u1', rule.id))!;
    await undoRuleApplication(db, 'u1', applicationId!);
    sqlite.exec("UPDATE transactions SET category_id = 'travel', subcategory_id = 'cab', category_source = 'rule' WHERE id = 'b'"); // re-applied later
    expect(await undoRuleApplication(db, 'u1', applicationId!)).toEqual({ status: 'ok', restored: 3, skipped: 0, alreadyUndone: true });
    expect(row('b').category_id).toBe('travel');
  });

  it('skips rows the user changed after the apply (and rows whose old category is gone)', async () => {
    const { rule, before } = await seedApplied();
    const { applicationId } = (await applyRuleToOthers(db, 'u1', rule.id))!;
    // b recategorized in Review afterwards; c set to the same category by hand (source 'user'); d left alone.
    sqlite.exec(`UPDATE transactions SET category_id = 'food', subcategory_id = 'delivery', category_source = 'user' WHERE id = 'b';
      UPDATE transactions SET category_source = 'user' WHERE id = 'c';`);
    expect(await undoRuleApplication(db, 'u1', applicationId!)).toEqual({ status: 'ok', restored: 1, skipped: 2, alreadyUndone: false });
    expect(cat('b')).toEqual({ ...before.b, subcategory_id: 'delivery' });
    expect(row('c')).toMatchObject({ category_id: 'travel', category_source: 'user' });
    expect(cat('d')).toEqual(before.d);

    // A previous category deleted since the apply cannot be restored: skipped, never a foreign key failure.
    sqlite.exec("UPDATE transactions SET category_id = 'travel', subcategory_id = 'cab', category_source = 'user' WHERE id IN ('b','c','d')");
    const again = (await applyRuleToOthers(db, 'u1', rule.id))!; // nothing differs now
    expect(again).toEqual({ updated: 0, applicationId: null });
    sqlite.exec("UPDATE transactions SET category_id = 'shop', subcategory_id = NULL, category_source = 'user' WHERE id = 'd'");
    const third = (await applyRuleToOthers(db, 'u1', rule.id))!;
    expect(third.updated).toBe(1);
    sqlite.exec("DELETE FROM categories WHERE id = 'shop'");
    expect(await undoRuleApplication(db, 'u1', third.applicationId!)).toMatchObject({ restored: 0, skipped: 1 });
    expect(row('d')).toMatchObject({ category_id: 'travel', category_source: 'rule' });
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('only works within the undo window', async () => {
    const { rule } = await seedApplied();
    const applyTime = new Date('2026-11-30T10:00:00.000Z');
    const { applicationId } = (await applyRuleToOthers(db, 'u1', rule.id, applyTime))!;
    expect(await undoRuleApplication(db, 'u1', applicationId!, new Date(applyTime.getTime() + UNDO_WINDOW_MS + 1000))).toEqual({ status: 'expired' });
    expect(row('b').category_id).toBe('travel');
    expect(await undoRuleApplication(db, 'u1', applicationId!, new Date(applyTime.getTime() + UNDO_WINDOW_MS - 1000))).toMatchObject({ status: 'ok', restored: 3 });
  });

  it('cleanup deletes application records older than a day', async () => {
    const { rule } = await seedApplied();
    const now = new Date('2026-11-30T10:00:00.000Z');
    const old = (await applyRuleToOthers(db, 'u1', rule.id, new Date(now.getTime() - 25 * 3600_000)))!;
    await undoRuleApplication(db, 'u1', old.applicationId!, new Date(now.getTime() - 25 * 3600_000));
    const recent = (await applyRuleToOthers(db, 'u1', rule.id, new Date(now.getTime() - 3600_000)))!;
    expect(await cleanupRuleApplications(db, now)).toEqual({ ruleApplicationsDeleted: 1 });
    expect(sqlite.prepare('SELECT id FROM merchant_rule_applications').all()).toEqual([{ id: recent.applicationId }]);
  });

  it('the scheduled handler runs the cleanup', async () => {
    sqlite.prepare("INSERT INTO merchant_rule_applications (id,user_id,previous,created_at) VALUES ('old','u1','[]','2020-01-01T00:00:00.000Z')").run();
    await app.scheduled({}, { DB: db } as any);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM merchant_rule_applications').get()).toEqual({ n: 0 });
  });
});

describe('match and undo through the Worker routes', () => {
  const env = () => ({ DB: db }) as any;
  const call = (method: string, path: string, body?: unknown, session: string | null = 's1') => app.fetch(new Request('https://app.example' + path, {
    method, headers: { 'content-type': 'application/json', ...(session ? { cookie: `ep_session=${session}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env());

  it('requires a session', async () => {
    for (const [method, path] of [['GET', '/merchant-rules/match?text=Zomato'], ['POST', '/merchant-rules/applications/x/undo']]) {
      expect((await call(method, path, undefined, null)).status).toBe(401);
    }
  });

  it('GET /merchant-rules/match and POST /transactions with autoCategory', async () => {
    tx('a', 'u1', 'Zomato');
    await call('PATCH', '/review/a/category', { categoryId: 'food', subcategoryId: 'dining' });
    const match: any = await (await call('GET', '/merchant-rules/match?text=' + encodeURIComponent('POS 4242 ZOMATO BANGALORE') + '&type=EXPENSE')).json();
    expect(match).toMatchObject({ merchantKey: 'zomato', match: { merchantName: 'Zomato', category: { id: 'food', name: 'Food' }, subcategory: { id: 'dining', name: 'Dining' } } });
    expect(await (await call('GET', '/merchant-rules/match?text=Chai')).json()).toEqual({ merchantKey: 'chai', match: null });
    expect((await (await call('GET', '/merchant-rules/match?text=Zomato', undefined, 's2')).json() as any).match).toBeNull();
    expect((await call('POST', '/merchant-rules/match')).status).toBe(405);

    // Auto with a match: rule category, PENDING for Review.
    const auto: any = await (await call('POST', '/transactions', { amount: 300, description: 'Zomato', type: 'EXPENSE', autoCategory: true })).json();
    expect(auto).toMatchObject({ reviewStatus: 'PENDING', categorySource: 'rule', category: { id: 'food' }, subcategory: { id: 'dining' } });
    // Auto without a match: rejected, nothing created.
    const count = () => (sqlite.prepare('SELECT COUNT(*) AS n FROM transactions').get() as any).n;
    const before = count();
    const blocked = await call('POST', '/transactions', { amount: 50, description: 'Chai', type: 'EXPENSE', autoCategory: true });
    expect(blocked.status).toBe(400);
    expect(await blocked.json()).toEqual({ error: 'No merchant rule matches this description. Pick a category.', code: 'NO_RULE_MATCH' });
    expect(count()).toBe(before);
    // An explicit category still wins over Auto; without the flag the old behavior (uncategorized) is unchanged.
    expect(await (await call('POST', '/transactions', { amount: 50, description: 'Zomato', type: 'EXPENSE', categoryId: 'travel', autoCategory: true })).json())
      .toMatchObject({ reviewStatus: 'APPROVED', category: { id: 'travel' }, categorySource: null });
    expect(await (await call('POST', '/transactions', { amount: 50, description: 'Chai', type: 'EXPENSE' })).json()).toMatchObject({ reviewStatus: 'APPROVED', category: null });
  });

  it('apply → undo roundtrip, idempotent, 404 for another user or unknown id, 410 after the window', async () => {
    const { rule, before } = await seedApplied();
    const applied: any = await (await call('POST', `/merchant-rules/${rule.id}/apply`)).json();
    expect(applied).toEqual({ ok: true, updated: 3, applicationId: expect.any(String) });

    const path = `/merchant-rules/applications/${applied.applicationId}/undo`;
    expect((await call('POST', path, undefined, 's2')).status).toBe(404); // not yours
    expect(row('b').category_id).toBe('travel');
    expect((await call('GET', path)).status).toBe(405);
    expect((await call('POST', '/merchant-rules/applications/nope/undo')).status).toBe(404);

    expect(await (await call('POST', path)).json()).toEqual({ ok: true, restored: 3, skipped: 0, alreadyUndone: false });
    expect({ b: cat('b'), c: cat('c'), d: cat('d'), e: cat('e'), f: cat('f') }).toEqual(before);
    expect(await (await call('POST', path)).json()).toEqual({ ok: true, restored: 3, skipped: 0, alreadyUndone: true });

    const again: any = await (await call('POST', `/merchant-rules/${rule.id}/apply`)).json();
    sqlite.prepare('UPDATE merchant_rule_applications SET created_at = ? WHERE id = ?').run(new Date(Date.now() - UNDO_WINDOW_MS - 60_000).toISOString(), again.applicationId);
    const expired = await call('POST', `/merchant-rules/applications/${again.applicationId}/undo`);
    expect(expired.status).toBe(410);
    expect(row('b').category_id).toBe('travel');
  });
});
