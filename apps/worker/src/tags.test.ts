import { beforeEach, describe, expect, it } from 'vitest';
import app from './app-main';
import { listTags, normalizeTag, parseTags, topTagSpend } from './tags';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

describe('normalizeTag / parseTags', () => {
  it('trims, lowercases, strips a leading #, turns spaces into dashes and drops other symbols', () => {
    expect(normalizeTag('  #Goa Trip ')).toBe('goa-trip');
    expect(normalizeTag('##Work')).toBe('work');
    expect(normalizeTag('team_lunch')).toBe('team_lunch');
    expect(normalizeTag('Q4  --  offsite!')).toBe('q4-offsite');
    expect(normalizeTag('café')).toBe('café');
    expect(normalizeTag('-x-')).toBe('x');
    expect(normalizeTag('#')).toBe('');
    expect(normalizeTag('!!!')).toBe('');
    expect(normalizeTag(null)).toBe('');
    expect(normalizeTag('a'.repeat(40))).toHaveLength(32);
    expect(normalizeTag('a'.repeat(31) + ' b')).toBe('a'.repeat(31)); // no trailing dash after truncation
  });

  it('dedupes, drops empty tags and limits a transaction to 10', () => {
    expect(parseTags(['Goa Trip', '#goa-trip', 'GOA-TRIP', ' ', 'work'])).toEqual({ tags: ['goa-trip', 'work'] });
    expect(parseTags(undefined)).toEqual({ tags: [] });
    expect(parseTags(Array.from({ length: 10 }, (_, i) => `t${i}`))).toMatchObject({ tags: expect.any(Array) });
    expect(parseTags(Array.from({ length: 11 }, (_, i) => `t${i}`))).toEqual({ error: 'A transaction can have at most 10 tags.' });
    expect(parseTags('goa')).toHaveProperty('error');
    expect(parseTags([1, 2])).toHaveProperty('error');
  });
});

let sqlite: Sqlite;
let db: D1Database;
const ts = '2026-11-01T10:00:00.000Z';
const env = () => ({ DB: db }) as any;
const call = (method: string, path: string, body?: unknown, session: string | null = 's1') => app.fetch(new Request('https://app.example' + path, {
  method, headers: { 'content-type': 'application/json', ...(session ? { cookie: `ep_session=${session}` } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
}), env());
const tagRows = () => sqlite.prepare('SELECT user_id, name FROM tags ORDER BY user_id, name').all() as any[];

beforeEach(() => {
  sqlite = migratedSqlite();
  db = d1(sqlite);
  sqlite.exec(`
    INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com'),('u2','Two','u2@example.com');
    INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z'),('s2','u2','2099-01-01T00:00:00Z');
    INSERT INTO categories (id,user_id,name,kind) VALUES ('food','u1','Food','expense');
    INSERT INTO friends (id,user_id,name,avatar_seed) VALUES ('f1','u1','Asha','Asha');
    INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,occurred_at,created_at,updated_at)
      VALUES ('p1','u1',500,'INR','EXPENSE','PENDING','Imported','${ts}','${ts}','${ts}'),
             ('other','u2',700,'INR','EXPENSE','APPROVED','Not yours','${ts}','${ts}','${ts}');
  `);
});

describe('tags through the Worker routes (real migrations, foreign keys on)', () => {
  it('requires a session', async () => {
    for (const [method, path] of [['GET', '/tags'], ['PUT', '/transactions/p1/tags']]) {
      const res = await call(method, path, method === 'PUT' ? { tags: ['x'] } : undefined, null);
      expect(res.status).toBe(401);
    }
  });

  it('creates with tags, filters by tag, lists usage and exports a Tags column', async () => {
    const res = await call('POST', '/transactions', { amount: 1200, description: 'Beach shack', type: 'EXPENSE', categoryId: 'food', tags: ['#Goa Trip', 'goa-trip', 'Friends'] });
    expect(res.status).toBe(201);
    const created: any = await res.json();
    expect(created.tags).toEqual(['friends', 'goa-trip']);
    await call('POST', '/transactions', { amount: 300, description: 'Cab', type: 'EXPENSE', tags: ['goa-trip'] });
    await call('POST', '/transactions', { amount: 40, description: 'Chai', type: 'EXPENSE' });

    const all: any[] = await (await call('GET', '/transactions')).json();
    expect(all.find(t => t.description === 'Chai').tags).toEqual([]);
    const goa: any[] = await (await call('GET', '/transactions?tag=%23Goa%20Trip')).json();
    expect(goa.map(t => t.description).sort()).toEqual(['Beach shack', 'Cab']);
    expect(await (await call('GET', '/transactions?tag=unknown')).json()).toEqual([]);

    expect(await (await call('GET', '/tags')).json()).toEqual([{ name: 'goa-trip', count: 2 }, { name: 'friends', count: 1 }]);

    const csv = await (await call('GET', '/transactions/export.csv?tag=goa-trip')).text();
    const lines = csv.replace('﻿', '').split('\r\n');
    expect(lines[0].endsWith('"Raw merchant","Tags"')).toBe(true);
    expect(lines).toHaveLength(3);
    expect(csv).toContain('"#friends #goa-trip"');
    expect(csv).not.toContain('Chai');

    // Dashboard: approved spending per tag. "Beach shack" has a category, so it is approved; both are.
    const dashboard: any = await (await call('GET', '/dashboard')).json();
    expect(dashboard.topTags).toEqual([{ name: 'goa-trip', count: 2, spent: 1500 }, { name: 'friends', count: 1, spent: 1200 }]);
  });

  it('rejects bad tag input on create without saving the transaction', async () => {
    const tooMany = await call('POST', '/transactions', { amount: 10, description: 'Too many', type: 'EXPENSE', tags: Array.from({ length: 11 }, (_, i) => `t${i}`) });
    expect(tooMany.status).toBe(400);
    expect((await call('POST', '/transactions', { amount: 10, description: 'Bad', type: 'EXPENSE', tags: 'goa' })).status).toBe(400);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = 'u1'").get()).toEqual({ n: 1 });
    expect(tagRows()).toEqual([]);
  });

  it('autoCategory + tags: a rule match keeps the tags, NO_RULE_MATCH creates neither transaction nor tags', async () => {
    // Teach a rule: recategorizing an imported Zomato transaction in Review learns zomato -> Food.
    sqlite.exec(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,occurred_at,created_at,updated_at)
      VALUES ('z1','u1',200,'INR','EXPENSE','PENDING','Zomato','Zomato','${ts}','${ts}','${ts}')`);
    expect((await call('PATCH', '/review/z1/category', { categoryId: 'food' })).status).toBe(200);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM merchant_rules').get()).toEqual({ n: 1 });
    const txCount = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = 'u1'").get() as any).n;
    const linkCount = () => (sqlite.prepare('SELECT COUNT(*) AS n FROM transaction_tags').get() as any).n;

    const before = txCount();
    const blocked = await call('POST', '/transactions', { amount: 50, description: 'Chai', type: 'EXPENSE', autoCategory: true, tags: ['goa-trip', 'snacks'] });
    expect(blocked.status).toBe(400);
    expect(await blocked.json()).toMatchObject({ code: 'NO_RULE_MATCH' });
    expect(txCount()).toBe(before);
    expect(tagRows()).toEqual([]);
    expect(linkCount()).toBe(0);

    const res = await call('POST', '/transactions', { amount: 300, description: 'POS 4242 ZOMATO BANGALORE', type: 'EXPENSE', autoCategory: true, tags: ['#Goa Trip'] });
    expect(res.status).toBe(201);
    const created: any = await res.json();
    expect(created).toMatchObject({ reviewStatus: 'PENDING', categorySource: 'rule', category: { id: 'food' }, tags: ['goa-trip'] });
    expect(txCount()).toBe(before + 1);
    expect(tagRows()).toEqual([{ user_id: 'u1', name: 'goa-trip' }]);
    const review: any[] = await (await call('GET', '/review')).json();
    expect(review.find(t => t.id === created.id).tags).toEqual(['goa-trip']);
    const goa: any[] = await (await call('GET', '/transactions?tag=goa-trip')).json();
    expect(goa.map(t => t.id)).toEqual([created.id]);
  });

  it('replaces tags on an existing transaction and cleans up tags nobody uses', async () => {
    let res = await call('PUT', '/transactions/p1/tags', { tags: ['Work', 'reimbursable'] });
    expect(await res.json()).toEqual({ ok: true, id: 'p1', tags: ['reimbursable', 'work'] });
    const review: any[] = await (await call('GET', '/review')).json();
    expect(review.find(t => t.id === 'p1').tags).toEqual(['reimbursable', 'work']);

    res = await call('PUT', '/transactions/p1/tags', { tags: ['work'] });
    expect(res.status).toBe(200);
    expect(tagRows()).toEqual([{ user_id: 'u1', name: 'work' }]);
    await call('PUT', '/transactions/p1/tags', { tags: [] });
    expect(tagRows()).toEqual([]);
    expect(await listTags(db, 'u1')).toEqual([]);

    expect((await call('PUT', '/transactions/p1/tags', {})).status).toBe(400);
    expect((await call('PUT', '/transactions/p1/tags', { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) })).status).toBe(400);
    expect((await call('GET', '/transactions/p1/tags')).status).toBe(405);
  });

  it('never tags another user\'s or an unknown transaction, and keeps tag lists per user', async () => {
    expect((await call('PUT', '/transactions/other/tags', { tags: ['mine'] })).status).toBe(404);
    expect((await call('PUT', '/transactions/nope/tags', { tags: ['mine'] })).status).toBe(404);
    expect(tagRows()).toEqual([]);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM transaction_tags').get()).toEqual({ n: 0 });

    await call('PUT', '/transactions/other/tags', { tags: ['goa-trip'] }, 's2');
    await call('PUT', '/transactions/p1/tags', { tags: ['goa-trip'] });
    expect(tagRows()).toEqual([{ user_id: 'u1', name: 'goa-trip' }, { user_id: 'u2', name: 'goa-trip' }]);
    expect(await (await call('GET', '/tags')).json()).toEqual([{ name: 'goa-trip', count: 1 }]);
    const u1Goa: any[] = await (await call('GET', '/transactions?tag=goa-trip')).json();
    expect(u1Goa.map(t => t.id)).toEqual(['p1']);
    // Clearing u1's tag must not remove u2's tag of the same name.
    await call('PUT', '/transactions/p1/tags', { tags: [] });
    expect(tagRows()).toEqual([{ user_id: 'u2', name: 'goa-trip' }]);
  });

  it('removes links with the transaction and counts only your share of split expenses', async () => {
    const split: any = await (await call('POST', '/transactions', {
      amount: 900, description: 'Dinner', type: 'EXPENSE', categoryId: 'food', tags: ['birthday'],
      split: [{ isUser: true, amount: 300 }, { friendId: 'f1', amount: 600 }],
    })).json();
    expect(split.type).toBe('FRIEND_EXPENSE');
    await call('PUT', '/transactions/p1/tags', { tags: ['birthday'] }); // PENDING: not in spend totals
    expect(await topTagSpend(db, 'u1')).toEqual([{ name: 'birthday', count: 1, spent: 300 }]);
    expect(await listTags(db, 'u1')).toEqual([{ name: 'birthday', count: 2 }]);

    sqlite.prepare('DELETE FROM transactions WHERE id = ?').run(split.id);
    expect(await listTags(db, 'u1')).toEqual([{ name: 'birthday', count: 1 }]);
    sqlite.exec("DELETE FROM transactions WHERE id = 'p1'");
    expect(await listTags(db, 'u1')).toEqual([]); // the orphan row stays but is hidden
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });
});
