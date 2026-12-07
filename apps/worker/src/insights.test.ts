import { beforeEach, describe, expect, it } from 'vitest';
import app from './app-main';
import { addPeriod, classifyGaps, classifyKind, detectRecurring, detectSeries, type Payment } from './recurring';
import { buildCashFlow, buildCategoryComparison, buildTopMerchants, monthRange, percentChange, savingsRate, shiftMonth } from './analytics';
import { alertMessage, crossedLevel, levelFor } from './budget-alerts';
import { currentMonth } from './user-features';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

const NOW = new Date('2026-12-07T10:00:00.000Z');
const pay = (amount: number, occurredAt: string, key = 'netflix', name = 'Netflix', extra: Partial<Payment> = {}): Payment =>
  ({ id: `${key}-${occurredAt}`, merchantKey: key, merchantName: name, amount, occurredAt: `${occurredAt}T09:00:00.000Z`, ...extra });

describe('recurring detection', () => {
  it('detects a monthly subscription with the next expected date and amount', () => {
    const item = detectSeries([pay(649, '2026-09-05'), pay(649, '2026-10-05'), pay(649, '2026-11-05')], NOW)!;
    expect(item).toMatchObject({ frequency: 'monthly', amount: 649, occurrences: 3, kind: 'subscription', status: 'active', priceIncrease: null });
    expect(item.nextExpectedAt.slice(0, 10)).toBe('2026-12-05');
  });

  it('needs at least 3 occurrences', () => {
    expect(detectSeries([pay(649, '2026-10-05'), pay(649, '2026-11-05')], NOW)).toBeNull();
  });

  it('rejects irregular intervals and amounts outside ±10%', () => {
    expect(detectSeries([pay(500, '2026-08-01'), pay(500, '2026-08-20'), pay(500, '2026-10-30')], NOW)).toBeNull();
    expect(detectSeries([pay(300, '2026-09-05'), pay(600, '2026-10-05'), pay(1200, '2026-11-05')], NOW)).toBeNull();
  });

  it('accepts amounts within ±10% and ignores unrelated one-off purchases from the same merchant', () => {
    const item = detectSeries([
      pay(1000, '2026-08-10', 'airtel', 'Airtel'), pay(1050, '2026-09-09', 'airtel', 'Airtel'), pay(4999, '2026-09-20', 'airtel', 'Airtel'),
      pay(980, '2026-10-10', 'airtel', 'Airtel'), pay(1020, '2026-11-10', 'airtel', 'Airtel'),
    ], NOW)!;
    expect(item).toMatchObject({ frequency: 'monthly', occurrences: 4, amount: 1020, kind: 'bill' });
  });

  it('collapses same-day duplicates instead of treating them as a rhythm', () => {
    expect(detectSeries([pay(199, '2026-11-01'), pay(199, '2026-11-01'), pay(199, '2026-11-01')], NOW)).toBeNull();
  });

  it('detects weekly and yearly rhythms and clamps month ends', () => {
    expect(detectSeries([pay(150, '2026-11-09', 'milk'), pay(150, '2026-11-16', 'milk'), pay(155, '2026-11-23', 'milk'), pay(150, '2026-11-30', 'milk')], NOW)!.frequency).toBe('weekly');
    expect(detectSeries([pay(1499, '2023-12-01', 'prime'), pay(1499, '2024-12-01', 'prime'), pay(1499, '2025-12-01', 'prime')], NOW)!.frequency).toBe('yearly');
    expect(addPeriod('2026-01-31T09:00:00.000Z', 'monthly').slice(0, 10)).toBe('2026-02-28');
    expect(classifyGaps([30, 31, 28])?.frequency).toBe('monthly');
    expect(classifyGaps([7, 30])).toBeNull();
  });

  it('flags a price increase that continues the rhythm', () => {
    const item = detectSeries([pay(499, '2026-08-05'), pay(499, '2026-09-05'), pay(499, '2026-10-05'), pay(649, '2026-11-05')], NOW)!;
    expect(item.amount).toBe(649);
    expect(item.occurrences).toBe(4);
    expect(item.priceIncrease).toMatchObject({ from: 499, to: 649, percent: 30.1 });
  });

  it('marks a series overdue when the expected payment is well past due', () => {
    const item = detectSeries([pay(649, '2026-06-05'), pay(649, '2026-07-05'), pay(649, '2026-08-05')], NOW)!;
    expect(item.status).toBe('overdue');
  });

  it('classifies EMIs and bills and groups by merchant key', () => {
    expect(classifyKind('Bajaj Finserv', 'Loans')).toBe('emi');
    expect(classifyKind('Home loan EMI')).toBe('emi');
    expect(classifyKind('BESCOM')).toBe('bill');
    expect(classifyKind('Vivo store')).toBe('subscription');
    const items = detectRecurring([
      pay(649, '2026-09-05'), pay(649, '2026-10-05'), pay(649, '2026-11-05'),
      pay(300, '2026-09-01', 'swiggy', 'Swiggy'), pay(450, '2026-09-03', 'swiggy', 'Swiggy'), pay(120, '2026-10-20', 'swiggy', 'Swiggy'),
    ], NOW);
    expect(items.map(i => i.merchantKey)).toEqual(['netflix']);
  });
});

describe('analytics math', () => {
  it('computes savings rate and percent change safely', () => {
    expect(savingsRate(100000, 60000)).toBe(40);
    expect(savingsRate(50000, 60000)).toBe(-20);
    expect(savingsRate(0, 1000)).toBeNull();
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(100, 0)).toBeNull();
  });

  it('builds month ranges across year boundaries', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(monthRange('2026-02', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });

  it('fills empty months in the cash flow and computes per-month savings', () => {
    const flow = buildCashFlow(['2026-10', '2026-11', '2026-12'], [
      { month: '2026-10', income: 100000 }, { month: '2026-10', expense: 25000.255 }, { month: '2026-12', expense: 500 },
    ]);
    expect(flow[0]).toMatchObject({ income: 100000, expense: 25000.26, savingsRate: 75 });
    expect(flow[1]).toMatchObject({ income: 0, expense: 0, savingsRate: null });
    expect(flow[2]).toMatchObject({ net: -500, savingsRate: null });
  });

  it('subtracts investments from saved cash and the savings rate', () => {
    const flow = buildCashFlow(['2026-12'], [{ month: '2026-12', income: 100, expense: 0, investments: 70 }]);
    expect(flow[0]).toMatchObject({ investments: 70, net: 30, savingsRate: 30 });
  });

  it('compares categories month over month and ranks top merchants', () => {
    const rows = [
      { month: '2026-12', categoryId: 'food', name: 'Food', icon: null, amount: 3000 },
      { month: '2026-11', categoryId: 'food', name: 'Food', icon: null, amount: 2000 },
      { month: '2026-11', categoryId: 'travel', name: 'Travel', icon: null, amount: 900 },
      { month: '2026-10', categoryId: 'travel', name: 'Travel', icon: null, amount: 99999 },
      { month: '2026-12', categoryId: null, name: null, icon: null, amount: 100 },
    ];
    expect(buildCategoryComparison(rows, '2026-12')).toEqual([
      { categoryId: 'food', name: 'Food', icon: null, current: 3000, previous: 2000, change: 1000, changePercent: 50 },
      { categoryId: null, name: 'Uncategorized', icon: null, current: 100, previous: 0, change: 100, changePercent: null },
      { categoryId: 'travel', name: 'Travel', icon: null, current: 0, previous: 900, change: -900, changePercent: -100 },
    ]);
    const top = buildTopMerchants([
      { merchant: 'Zomato', merchantKey: 'zomato', description: 'x', amount: 300 },
      { merchant: null, merchantKey: null, description: 'Zomato', amount: 200 },
      { merchant: 'Uber', merchantKey: 'uber', description: 'x', amount: 450 },
    ]);
    expect(top).toEqual([{ merchantKey: 'zomato', name: 'Zomato', total: 500, count: 2 }, { merchantKey: 'uber', name: 'Uber', total: 450, count: 1 }]);
  });
});

describe('budget thresholds', () => {
  it('maps percentages to alert levels', () => {
    expect(levelFor(79)).toBeNull();
    expect(levelFor(80)).toBe(80);
    expect(levelFor(99)).toBe(80);
    expect(levelFor(100)).toBe(100);
    expect(levelFor(140)).toBe(100);
  });

  it('reports only the threshold a change crossed', () => {
    expect(crossedLevel(700, 850, 1000)).toBe(80);
    expect(crossedLevel(850, 900, 1000)).toBeNull();
    expect(crossedLevel(700, 1100, 1000)).toBe(100);
    expect(crossedLevel(900, 1000, 1000)).toBe(100);
    expect(crossedLevel(700, 850, 0)).toBeNull();
    expect(alertMessage('Food', 85, 'category')).toBe("You've used 85% of your Food budget.");
    expect(alertMessage('x', 120, 'overall')).toContain('monthly spending limit');
  });
});

// Routes, through the real Worker with an in-memory SQLite database.
let sqlite: Sqlite;
let db: D1Database;
const month = currentMonth();
const prev = shiftMonth(month, -1);
const env = () => ({ DB: db }) as any;
const call = (method: string, path: string, body?: unknown, session: string | null = 's1') =>
  app.fetch(new Request('https://app.example' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(session ? { cookie: `ep_session=${session}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env());
function tx(id: string, user: string, amount: number, type: string, at: string, opts: { category?: string | null; merchant?: string; status?: string } = {}) {
  sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,occurred_at,category_id,created_at,updated_at)
    VALUES (?,?,?,'INR',?,?,?,?,?,?,?,?)`).run(id, user, amount, type, opts.status || 'APPROVED', opts.merchant || id, opts.merchant || null, at, opts.category ?? null, at, at);
}

beforeEach(() => {
  sqlite = migratedSqlite();
  db = d1(sqlite);
  sqlite.exec(`
    INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com'),('u2','Two','u2@example.com');
    INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z'),('s2','u2','2099-01-01T00:00:00Z');
    INSERT INTO categories (id,user_id,name,icon,kind,monthly_limit) VALUES ('food','u1','Food','🍔','expense',1000),('salary','u1','Salary',NULL,'income',NULL),('u2food','u2','Food',NULL,'expense',NULL);
  `);
});

describe('insights routes', () => {
  it('requires a session', async () => {
    expect((await call('GET', '/insights', undefined, null)).status).toBe(401);
    expect((await call('GET', '/recurring', undefined, null)).status).toBe(401);
    expect((await call('GET', '/budgets/alerts', undefined, null)).status).toBe(401);
  });

  it('computes cash flow, savings rate and categories for the signed-in user only', async () => {
    tx('sal', 'u1', 100000, 'INCOME', `${month}-01T10:00:00.000Z`, { category: 'salary' });
    tx('investment', 'u1', 10000, 'INVESTMENT', `${month}-01T10:00:00.000Z`);
    tx('f1', 'u1', 3000, 'EXPENSE', `${month}-02T10:00:00.000Z`, { category: 'food', merchant: 'Zomato' });
    tx('f0', 'u1', 2000, 'EXPENSE', `${prev}-02T10:00:00.000Z`, { category: 'food', merchant: 'Zomato' });
    tx('pending', 'u1', 999, 'EXPENSE', `${month}-03T10:00:00.000Z`, { category: 'food', status: 'PENDING' });
    tx('other', 'u2', 77777, 'EXPENSE', `${month}-02T10:00:00.000Z`, { category: 'u2food', merchant: 'Secret' });
    const res = await call('GET', '/insights?months=12');
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.cashFlow).toHaveLength(12);
    expect(body.thisMonth).toMatchObject({ income: 100000, expense: 3000, investments: 10000, net: 87000, savingsRate: 87 });
    expect(body.totals).toMatchObject({ investments: 10000, net: 85000, savingsRate: 85 });
    expect(body.hasEnoughData).toBe(true);
    expect(body.categories[0]).toMatchObject({ name: 'Food', current: 3000, previous: 2000, changePercent: 50 });
    expect(body.topMerchants).toEqual([{ merchantKey: 'zomato', name: 'Zomato', total: 5000, count: 2 }]);
    expect(JSON.stringify(body)).not.toContain('Secret');
    expect((await call('GET', '/insights?months=7')).status).toBe(400);
  });

  it('lists recurring payments, persists a dismissal and can restore it', async () => {
    for (const m of [-3, -2, -1]) tx('nf' + m, 'u1', 649, 'EXPENSE', `${shiftMonth(month, m)}-05T10:00:00.000Z`, { merchant: 'Netflix' });
    for (const m of [-3, -2, -1]) tx('x' + m, 'u2', 649, 'EXPENSE', `${shiftMonth(month, m)}-05T10:00:00.000Z`, { merchant: 'Hidden' });
    let body: any = await (await call('GET', '/recurring')).json();
    expect(body.items.map((i: any) => i.merchantName)).toEqual(['Netflix']);
    expect((await call('POST', '/recurring/dismissals', { merchantKey: 'netflix', merchantName: 'Netflix' })).status).toBe(201);
    body = await (await call('GET', '/recurring')).json();
    expect(body.items).toEqual([]);
    expect(body.dismissed[0]).toMatchObject({ merchantKey: 'netflix', merchantName: 'Netflix' });
    expect((await call('DELETE', '/recurring/dismissals/netflix', undefined, 's2')).status).toBe(404);
    expect((await call('DELETE', '/recurring/dismissals/netflix')).status).toBe(200);
    body = await (await call('GET', '/recurring')).json();
    expect(body.items).toHaveLength(1);
  });

  it('returns budget alerts and the threshold a new expense crossed', async () => {
    tx('a', 'u1', 700, 'EXPENSE', `${month}-02T10:00:00.000Z`, { category: 'food' });
    let body: any = await (await call('GET', '/budgets/alerts')).json();
    expect(body.alerts).toEqual([]);
    expect(body.monthlyLimit).toBeNull();
    tx('b', 'u1', 150, 'EXPENSE', `${month}-03T10:00:00.000Z`, { category: 'food' });
    body = await (await call('GET', '/budgets/alerts?transactionId=b')).json();
    expect(body.alerts).toHaveLength(1);
    expect(body.crossed).toEqual([expect.objectContaining({ name: 'Food', percent: 85, level: 80, message: "You've used 85% of your Food budget." })]);
    // Another user's transaction id reveals nothing.
    tx('c', 'u2', 5000, 'EXPENSE', `${month}-03T10:00:00.000Z`, { category: 'u2food' });
    body = await (await call('GET', '/budgets/alerts?transactionId=c')).json();
    expect(body.crossed).toEqual([]);
  });

  it('dashboard has no fake monthly limit until the user sets one', async () => {
    tx('a', 'u1', 700, 'EXPENSE', `${month}-02T10:00:00.000Z`, { category: 'food' });
    let body: any = await (await call('GET', '/dashboard')).json();
    expect(body.budget).toBeNull();
    expect(body.monthExpenses).toBe(700);
    await call('PATCH', '/settings/monthly-spending-limit', { monthlySpendingLimit: 1000 });
    body = await (await call('GET', '/dashboard')).json();
    expect(body).toMatchObject({ budget: 1000, budgetUsedPercent: 70 });
  });
});
