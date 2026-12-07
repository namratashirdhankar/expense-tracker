import { beforeEach, describe, expect, it } from 'vitest';
import app from './app-main';
import { normalizeTagName, parseTagList } from './tags';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

let sqlite: Sqlite;
let db: D1Database;
const env = () => ({ DB: db }) as any;
const call = (method: string, path: string, body?: unknown, session: string | null = 's1') =>
  app.fetch(new Request('https://app.example' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(session ? { cookie: `ep_session=${session}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env());

function tx(id: string, user: string, amount: number, type = 'EXPENSE', status = 'APPROVED', category: string | null = 'food') {
  sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,occurred_at,category_id,created_at,updated_at)
    VALUES (?,?,?,'INR',?,?,?,?,'2026-11-02T10:00:00Z',?,'2026-11-02T10:00:00Z','2026-11-02T10:00:00Z')`).run(id, user, amount, type, status, id, id, category);
}

beforeEach(() => {
  sqlite = migratedSqlite();
  db = d1(sqlite);
  sqlite.exec(`
    INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com'),('u2','Two','u2@example.com');
    INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z'),('s2','u2','2099-01-01T00:00:00Z');
    INSERT INTO categories (id,user_id,name,icon,kind) VALUES ('food','u1','Food','🍔','expense'),('travel','u1','Travel','✈️','expense');
  `);
  tx('a', 'u1', 1000); tx('b', 'u1', 500, 'EXPENSE', 'APPROVED', 'travel'); tx('c', 'u1', 300, 'EXPENSE', 'PENDING'); tx('theirs', 'u2', 99, 'EXPENSE', 'APPROVED', null);
});

describe('tag names', () => {
  it('normalizes typed tags', () => {
    expect(normalizeTagName('#Goa Trip')).toBe('goa-trip');
    expect(normalizeTagName('  ##work_travel!! ')).toBe('work-travel');
    expect(normalizeTagName('###')).toBe('');
    expect(normalizeTagName('a'.repeat(50))).toHaveLength(32);
  });
  it('validates lists', () => {
    expect(parseTagList(['#Goa', 'goa', 'Work'])).toEqual({ tags: ['goa', 'work'] });
    expect(parseTagList('goa')).toHaveProperty('error');
    expect(parseTagList([1])).toHaveProperty('error');
    expect(parseTagList(['!!!'])).toHaveProperty('error');
    expect(parseTagList(Array.from({ length: 11 }, (_, i) => `t${i}`))).toHaveProperty('error');
  });
});

describe('tag routes', () => {
  it('requires a session', async () => {
    expect((await call('GET', '/tags', undefined, null)).status).toBe(401);
    expect((await call('PUT', '/transactions/a/tags', { tags: ['x'] }, null)).status).toBe(401);
  });

  it('sets, lists, filters and removes tags on a transaction', async () => {
    const res = await call('PUT', '/transactions/a/tags', { tags: ['#Goa Trip', 'work'] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ transactionId: 'a', tags: ['goa-trip', 'work'] });
    await call('PUT', '/transactions/b/tags', { tags: ['goa-trip'] });

    const list: any = await (await call('GET', '/tags')).json();
    expect(list.tags).toEqual([{ id: expect.any(String), name: 'goa-trip', count: 2 }, { id: expect.any(String), name: 'work', count: 1 }]);
    expect(list.assignments).toEqual({ a: ['goa-trip', 'work'], b: ['goa-trip'] });

    // Removing a tag from the transaction keeps the tag itself (for autocomplete).
    expect(await (await call('PUT', '/transactions/a/tags', { tags: ['goa-trip'] })).json()).toMatchObject({ tags: ['goa-trip'] });
    const after: any = await (await call('GET', '/tags')).json();
    expect(after.tags.find((t: any) => t.name === 'work').count).toBe(0);
    expect((await call('PUT', '/transactions/a/tags', { tags: 'nope' })).status).toBe(400);
  });

  it('never touches another user\'s transactions or tags', async () => {
    expect((await call('PUT', '/transactions/theirs/tags', { tags: ['mine'] })).status).toBe(404);
    await call('PUT', '/transactions/theirs/tags', { tags: ['secret'] }, 's2');
    const mine: any = await (await call('GET', '/tags')).json();
    expect(mine.tags).toEqual([]);
    const theirTag: any = (await (await call('GET', '/tags', undefined, 's2')).json()).tags[0];
    expect((await call('DELETE', `/tags/${theirTag.id}`)).status).toBe(404);
    expect((await call('GET', '/tags/summary?tag=secret')).status).toBe(404);
    // Same name for two users is allowed (unique per user).
    expect((await call('POST', '/tags', { name: 'secret' })).status).toBe(201);
  });

  it('summarizes approved spending for a tag for the dashboard filter', async () => {
    await call('PUT', '/transactions/a/tags', { tags: ['goa-trip'] });
    await call('PUT', '/transactions/b/tags', { tags: ['goa-trip'] });
    await call('PUT', '/transactions/c/tags', { tags: ['goa-trip'] });
    const summary: any = await (await call('GET', '/tags/summary?tag=%23Goa-Trip')).json();
    expect(summary).toMatchObject({ tag: 'goa-trip', count: 3, pending: 1, expenses: 1500, income: 0 });
    expect(summary.byCategory.map((c: any) => [c.name, c.amount])).toEqual([['Food', 1000], ['Travel', 500]]);
  });

  it('deletes a tag everywhere, cascades with transactions, and is exported / removed with the account', async () => {
    await call('PUT', '/transactions/a/tags', { tags: ['goa-trip', 'work'] });
    const exported: any = await (await call('GET', '/account/export.json')).json();
    expect(exported.tags.map((t: any) => t.name)).toEqual(['goa-trip', 'work']);
    expect(exported.transactions.find((t: any) => t.id === 'a').tags).toEqual(['goa-trip', 'work']);

    const work = exported.tags.find((t: any) => t.name === 'work');
    expect((await call('DELETE', `/tags/${work.id}`)).status).toBe(200);
    expect((await (await call('GET', '/tags')).json() as any).assignments).toEqual({ a: ['goa-trip'] });

    sqlite.exec("DELETE FROM transactions WHERE id = 'a'");
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM transaction_tags').get() as any).n).toBe(0);

    await call('PUT', '/transactions/b/tags', { tags: ['goa-trip'] });
    expect((await call('DELETE', '/account', { confirm: 'DELETE' })).status).toBe(200);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM tags WHERE user_id = 'u1'").get() as any).n).toBe(0);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM transaction_tags WHERE user_id = 'u1'").get() as any).n).toBe(0);
  });
});
