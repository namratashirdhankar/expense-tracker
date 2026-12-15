import { beforeEach, describe, expect, it } from 'vitest';
import app from './app-main';
import { currentMonth } from './user-features';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

// Friend settlements, JSON export, account deletion and category budgets, through the real Worker routes.
let sqlite: Sqlite;
let db: D1Database;
const month = currentMonth();
const inMonth = `${month}-02T10:00:00.000Z`;

const env = () => ({ DB: db }) as any;
const call = (method: string, path: string, body?: unknown, session: string | null = 's1', contentType = 'application/json') =>
  app.fetch(new Request('https://app.example' + path, {
    method,
    headers: { 'content-type': contentType, ...(session ? { cookie: `ep_session=${session}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env());

function splitExpense(id: string, user: string, total: number, friendShare: number, friendId: string, opts: { paidByFriend?: boolean; status?: string; category?: string; at?: string } = {}) {
  sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,occurred_at,category_id,paid_by_friend_id,created_at,updated_at)
    VALUES (?,?,?,'INR','FRIEND_EXPENSE',?,?,?,?,?,?,?,?)`).run(id, user, total, opts.status || 'APPROVED', id, id, opts.at || inMonth,
    opts.category || 'food', opts.paidByFriend ? friendId : null, inMonth, inMonth);
  sqlite.prepare('INSERT INTO transaction_splits (id,transaction_id,friend_id,label,amount,is_user) VALUES (?,?,NULL,?,?,1)').run(id + '-me', id, 'Me', total - friendShare);
  sqlite.prepare('INSERT INTO transaction_splits (id,transaction_id,friend_id,label,amount,is_user) VALUES (?,?,?,?,?,0)').run(id + '-f', id, friendId, 'Friend', friendShare);
}
function expense(id: string, user: string, amount: number, category: string, opts: { status?: string; at?: string; type?: string } = {}) {
  sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,occurred_at,category_id,created_at,updated_at)
    VALUES (?,?,?,'INR',?,?,?,?,?,?,?,?)`).run(id, user, amount, opts.type || 'EXPENSE', opts.status || 'APPROVED', id, id, opts.at || inMonth, category, inMonth, inMonth);
}
const friendsList = async () => (await (await call('GET', '/friends')).json()) as any[];
const friend = async (id: string) => (await friendsList()).find(f => f.id === id);

beforeEach(() => {
  sqlite = migratedSqlite();
  db = d1(sqlite);
  sqlite.exec(`
    INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com'),('u2','Two','u2@example.com');
    INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z'),('s2','u2','2099-01-01T00:00:00Z');
    INSERT INTO categories (id,user_id,name,icon,kind,monthly_limit) VALUES ('food','u1','Food','🍔','expense',1000),('travel','u1','Travel','✈️','expense',NULL),
      ('salary','u1','Salary',NULL,'income',NULL),('u2food','u2','Food',NULL,'expense',500);
    INSERT INTO friends (id,user_id,name,phone) VALUES ('sh','u1','Shashank','+919900000001'),('om','u1','Om',NULL),('x','u2','Xavier',NULL);
  `);
});

describe('friend settlements', () => {
  it('rejects cross-origin browser mutations and deceptive content types', async () => {
    splitExpense('dinner', 'u1', 2400, 800, 'sh');
    for (const path of ['/friends/sh/settlements', '/recurring/dismiss', '/tags', '/statement-import/preview']) {
      const response = await app.fetch(new Request('https://app.example' + path, {
        method: 'POST', headers: { cookie: 'ep_session=s1', origin: 'https://evil.example', 'content-type': 'text/plain;application/json' }, body: '{}',
      }), env());
      expect(response.status, path).toBe(403);
    }
    expect((await call('POST', '/friends/sh/settlements', {}, 's1', 'text/plain;application/json')).status).toBe(415);
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM friend_settlements').get() as any).n).toBe(0);
  });
  it('a double-submitted full settlement records only one row (the second gets 409)', async () => {
    splitExpense('dinner', 'u1', 2400, 800, 'sh');
    // Both requests read the 800 balance before either inserts; the conditional INSERT lets only one through.
    const [a, b] = await Promise.all([call('POST', '/friends/sh/settlements', {}), call('POST', '/friends/sh/settlements', {})]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(((await (b.status === 409 ? b : a).json()) as any).error).toMatch(/already been settled/);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM friend_settlements WHERE friend_id = 'sh'").get() as any).n).toBe(1);
    expect(await friend('sh')).toMatchObject({ owed: 0, owes: 0, balance: 0 });
  });

  it('requires a session and only touches the user\'s own friends', async () => {
    expect((await call('GET', '/friends/sh/settlements', undefined, null)).status).toBe(401);
    expect((await call('GET', '/friends/x/settlements')).status).toBe(404);
    expect((await call('POST', '/friends/x/settlements', { amount: 10 })).status).toBe(404);
  });

  it('settles partially, then fully, and keeps a history; undo restores the balance', async () => {
    splitExpense('dinner', 'u1', 2400, 800, 'sh');
    expect((await friend('sh')).owed).toBe(800);

    const partial = await call('POST', '/friends/sh/settlements', { amount: 300, note: 'UPI' });
    expect(partial.status).toBe(201);
    const partialBody: any = await partial.json();
    expect(partialBody.balance).toBe(500);
    expect(partialBody.settlement).toMatchObject({ amount: 300, direction: 'received', note: 'UPI' });
    expect((await friend('sh')).owed).toBe(500);

    expect((await call('POST', '/friends/sh/settlements', { amount: 501 })).status).toBe(400);
    expect((await call('POST', '/friends/sh/settlements', { amount: -5 })).status).toBe(400);

    const full: any = await (await call('POST', '/friends/sh/settlements', {})).json();
    expect(full.settlement.amount).toBe(500);
    expect(full.balance).toBe(0);
    expect(await friend('sh')).toMatchObject({ owed: 0, owes: 0, balance: 0 });
    expect((await call('POST', '/friends/sh/settlements', { amount: 1 })).status).toBe(400); // nothing left to settle

    const history: any = await (await call('GET', '/friends/sh/settlements')).json();
    expect(history.friend).toMatchObject({ id: 'sh', balance: 0 });
    expect(history.settlements.map((s: any) => s.amount).sort()).toEqual([300, 500]);

    const undo = await call('DELETE', `/friends/sh/settlements/${full.settlement.id}`);
    expect(await undo.json()).toEqual({ ok: true, balance: 500 });
    expect((await call('DELETE', `/friends/sh/settlements/${full.settlement.id}`)).status).toBe(404);

    const dashboard: any = await (await call('GET', '/dashboard')).json();
    expect(dashboard.receivable).toBe(500);
  });

  it('records a payment the user made to a friend they owe', async () => {
    splitExpense('cab', 'u1', 600, 300, 'om', { paidByFriend: true }); // Om paid, my share 300
    expect((await friend('om')).owes).toBe(300);
    const body: any = await (await call('POST', '/friends/om/settlements', { amount: 100 })).json();
    expect(body.settlement.direction).toBe('paid');
    expect(await friend('om')).toMatchObject({ owes: 200, balance: -200 });
    expect((await (await call('GET', '/dashboard')).json() as any).payable).toBe(200);
  });

  it('rejects non-JSON posts', async () => {
    splitExpense('dinner', 'u1', 2400, 800, 'sh');
    expect((await call('POST', '/friends/sh/settlements', { amount: 100 }, 's1', 'text/plain')).status).toBe(415);
  });
});

describe('category budgets', () => {
  it('reports this month\'s spend per budgeted category with warning and over states', async () => {
    expense('a', 'u1', 700, 'food');
    splitExpense('b', 'u1', 400, 200, 'sh'); // my share 200 in Food
    expense('pending', 'u1', 5000, 'food', { status: 'PENDING' });
    expense('old', 'u1', 5000, 'food', { at: '2020-01-05T10:00:00.000Z' });
    expense('u2', 'u2', 900, 'u2food');
    const body: any = await (await call('GET', '/budgets')).json();
    expect(body.month).toBe(month);
    expect(body.budgets).toEqual([{ categoryId: 'food', name: 'Food', icon: '🍔', limit: 1000, spent: 900, remaining: 100, percent: 90, status: 'warning' }]);

    expense('c', 'u1', 200, 'food');
    const over: any = await (await call('GET', '/budgets')).json();
    expect(over.budgets[0]).toMatchObject({ spent: 1100, percent: 110, status: 'over', remaining: -100 });
    expect((await call('GET', '/budgets?month=2020-13')).status).toBe(400);
    expect(((await (await call('GET', '/budgets?month=2020-01')).json()) as any).budgets[0].spent).toBe(5000);
  });

  it('sets and clears a category budget', async () => {
    expect(await (await call('PATCH', '/categories/travel/budget', { monthlyLimit: 2500 })).json()).toEqual({ id: 'travel', monthlyLimit: 2500 });
    expect(((await (await call('GET', '/budgets')).json()) as any).budgets.map((b: any) => b.categoryId)).toEqual(['food', 'travel']);
    expect((await call('PATCH', '/categories/travel/budget', { monthlyLimit: 0 })).status).toBe(400);
    expect((await call('PATCH', '/categories/salary/budget', { monthlyLimit: 10 })).status).toBe(400);
    expect((await call('PATCH', '/categories/u2food/budget', { monthlyLimit: 10 })).status).toBe(404);
    await call('PATCH', '/categories/food/budget', { monthlyLimit: null });
    expect(((await (await call('GET', '/budgets')).json()) as any).budgets.map((b: any) => b.categoryId)).toEqual(['travel']);
  });
});

describe('data export and account deletion', () => {
  it('exports all of the user\'s data as a JSON download, without other users\' data or secrets', async () => {
    splitExpense('dinner', 'u1', 2400, 800, 'sh');
    await call('POST', '/friends/sh/settlements', { amount: 300 });
    const response = await call('GET', '/account/export.json');
    expect(response.headers.get('content-disposition')).toMatch(/attachment; filename="expensepilot-export-\d{4}-\d{2}-\d{2}\.json"/);
    const data: any = await response.json();
    expect(data).toMatchObject({ format: 'expensepilot-export', version: 1, profile: { name: 'One', email: 'u1@example.com' } });
    expect(data.categories.map((c: any) => c.id).sort()).toEqual(['food', 'salary', 'travel']);
    expect(data.friends.map((f: any) => f.id).sort()).toEqual(['om', 'sh']);
    expect(data.friends.find((f: any) => f.id === 'sh').balance).toBe(500);
    expect(data.transactions).toHaveLength(1);
    expect(data.transactions[0].splits).toHaveLength(2);
    expect(data.settlements).toHaveLength(1);
    expect(JSON.stringify(data)).not.toContain('u2@example.com');
    expect(JSON.stringify(data)).not.toContain('Xavier');
  });

  it('requires the typed confirmation, then deletes everything the user owns and ends the session', async () => {
    splitExpense('dinner', 'u1', 2400, 800, 'sh');
    await call('POST', '/friends/sh/settlements', { amount: 300 });
    sqlite.exec(`INSERT INTO merchant_rules (id,user_id,merchant_key,merchant_name,category_id,created_at,updated_at) VALUES ('r1','u1','dinner','Dinner','food','x','x')`);
    expense('u2tx', 'u2', 50, 'u2food');

    expect((await call('DELETE', '/account', { confirm: 'delete me' })).status).toBe(400);
    expect((await call('DELETE', '/account', { confirm: 'DELETE' }, 's1', 'text/plain')).status).toBe(415);
    expect((await call('DELETE', '/account', { confirm: 'DELETE' }, null)).status).toBe(401);

    const response = await call('DELETE', '/account', { confirm: 'DELETE' });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('ep_session=;');
    for (const table of ['transactions', 'categories', 'friends', 'friend_settlements', 'merchant_rules', 'sessions']) {
      expect((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = 'u1'`).get() as any).n).toBe(0);
    }
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM users WHERE id = 'u1'").get() as any).n).toBe(0);
    expect((sqlite.prepare('SELECT COUNT(*) AS n FROM transaction_splits').get() as any).n).toBe(0);
    // The other user is untouched.
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = 'u2'").get() as any).n).toBe(1);
    expect((await call('GET', '/friends', undefined, 's1')).status).toBe(401);
  });
});

describe('DELETE /transactions/:id', () => {
  it('deletes only your own transaction, with its splits and tags, and keeps its email from being re-imported', async () => {
    splitExpense('del-1', 'u1', 900, 300, 'sh');
    sqlite.exec(`INSERT INTO imported_messages (id,user_id,provider,provider_message_id,sender,subject,confidence,transaction_id) VALUES ('m1','u1','gmail','gm-1','bank','UPI','high','del-1');`);
    expense('other-user', 'u2', 50, 'food');

    expect((await call('DELETE', '/transactions/other-user')).status).toBe(404);
    expect((await call('DELETE', '/transactions/del-1')).status).toBe(200);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE id = 'del-1'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM transaction_splits WHERE transaction_id = 'del-1'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT confidence, transaction_id FROM imported_messages WHERE id = 'm1'").get()).toEqual({ confidence: 'ignored', transaction_id: null });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE id = 'other-user'").get()).toEqual({ n: 1 });
    expect((await call('DELETE', '/transactions/del-1')).status).toBe(404);

    // Deleting the last transaction of an email-sender account hides that account; bank accounts in use stay.
    sqlite.exec(`INSERT INTO accounts (id,user_id,name,type,provider) VALUES ('acc-news','u1','MEDIUM alerts','email_import','MEDIUM'),('acc-bank','u1','HDFC alerts','email_import','HDFC');`);
    expense('news-1', 'u1', 5, 'food'); expense('bank-1', 'u1', 50, 'food'); expense('bank-2', 'u1', 60, 'food');
    sqlite.exec(`UPDATE transactions SET account_id = 'acc-news' WHERE id = 'news-1'; UPDATE transactions SET account_id = 'acc-bank' WHERE id IN ('bank-1','bank-2');`);
    await call('DELETE', '/transactions/news-1'); await call('DELETE', '/transactions/bank-1');
    expect(sqlite.prepare("SELECT id, active FROM accounts WHERE id IN ('acc-news','acc-bank') ORDER BY id").all()).toEqual([{ id: 'acc-bank', active: 1 }, { id: 'acc-news', active: 0 }]);
  });
});

describe('DELETE /categories/:id', () => {
  it('archives your category, drops its merchant rules, keeps history, and restores it on re-create', async () => {
    expense('cat-hist', 'u1', 120, 'travel');
    sqlite.exec(`INSERT INTO merchant_rules (id,user_id,merchant_key,merchant_name,category_id,created_at,updated_at) VALUES ('r-travel','u1','uber','Uber','travel','2026-12-01','2026-12-01');`);

    expect((await call('DELETE', '/categories/travel', undefined, 's2')).status).toBe(404); // not u2's
    expect((await call('DELETE', '/categories/travel')).status).toBe(200);
    expect((await call('DELETE', '/categories/travel')).status).toBe(404); // already removed

    const boot = await (await call('GET', '/bootstrap')).json() as any;
    expect(boot.categories.map((c: any) => c.id)).not.toContain('travel');
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM merchant_rules WHERE id = 'r-travel'").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT category_id FROM transactions WHERE id = 'cat-hist'").get()).toEqual({ category_id: 'travel' });

    const again = await call('POST', '/categories', { name: 'travel', kind: 'expense' });
    expect(again.status).toBe(201);
    expect(((await again.json()) as any).id).toBe('travel');
  });
});
