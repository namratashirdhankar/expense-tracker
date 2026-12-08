import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import app from './app-main';
import { agentRequest, basicIntent } from './agent';
import { insightsForUser } from './analytics';
import { budgetAlertsForUser } from './budget-alerts';
import { istDate, istDayStartUtc, istMonth } from './ist';
import { detectSeries } from './recurring';
import { categoryBudgets, currentMonth } from './user-features';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

// occurred_at is UTC; the app's calendar is IST (+05:30). 2026-11-30T19:30Z is 1 December 01:00 in India.
const LATE_NOV_UTC = '2026-11-30T19:30:00.000Z';
let sqlite: Sqlite;
let db: D1Database;
const env = () => ({ DB: db }) as any;
function tx(id: string, amount: number, type: string, at: string, status = 'APPROVED', category: string | null = 'food') {
  sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,occurred_at,category_id,created_at,updated_at)
    VALUES (?,'u1',?,'INR',?,?,?,?,?,?,?)`).run(id, amount, type, status, id, at, category, at, at);
}

beforeEach(() => {
  sqlite = migratedSqlite();
  db = d1(sqlite);
  sqlite.exec(`
    INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com');
    INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z');
    INSERT INTO categories (id,user_id,name,icon,kind,monthly_limit) VALUES ('food','u1','Food','🍔','expense',600),('salary','u1','Salary',NULL,'income',NULL);
  `);
});
afterEach(() => vi.useRealTimers());

describe('IST helpers', () => {
  it('derive dates and months in India time', () => {
    expect(istDate(LATE_NOV_UTC)).toBe('2026-12-01');
    expect(istMonth(LATE_NOV_UTC)).toBe('2026-12');
    expect(currentMonth(new Date(LATE_NOV_UTC))).toBe('2026-12');
    expect(istMonth('2026-11-30T18:29:59.000Z')).toBe('2026-11');
    expect(istDayStartUtc('2026-12-01')).toBe('2026-11-30T18:30:00.000Z');
    const row = sqlite.prepare(`SELECT substr(datetime(?, '+330 minutes'), 1, 7) AS m`).get(LATE_NOV_UTC) as any;
    expect(row.m).toBe('2026-12');
  });
});

describe('month bucketing uses IST', () => {
  it('a payment at 2026-11-30T19:30Z counts in December for budgets, insights and alerts', async () => {
    tx('late', 500, 'EXPENSE', LATE_NOV_UTC);
    tx('nov', 100, 'EXPENSE', '2026-11-30T18:00:00.000Z'); // 23:30 IST on 30 Nov
    const dec = await categoryBudgets(db, 'u1', '2026-12');
    expect(dec.budgets[0]).toMatchObject({ categoryId: 'food', spent: 500 });
    expect((await categoryBudgets(db, 'u1', '2026-11')).budgets[0].spent).toBe(100);

    const insights: any = await insightsForUser(db, 'u1', { month: '2026-12' });
    expect(insights.cashFlow.find((m: any) => m.month === '2026-12').expense).toBe(500);
    expect(insights.cashFlow.find((m: any) => m.month === '2026-11').expense).toBe(100);

    const alerts = await budgetAlertsForUser(db, 'u1', 'late', '2026-12');
    expect(alerts.crossed).toEqual([expect.objectContaining({ categoryId: 'food', percent: 83 })]);
  });

  it('the dashboard reports this IST month\'s income, expenses, savings and pending count', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00.000Z'));
    tx('late', 500, 'EXPENSE', LATE_NOV_UTC);
    tx('sal', 50000, 'INCOME', '2026-11-30T20:00:00.000Z', 'APPROVED', 'salary');
    tx('oldsal', 40000, 'INCOME', '2026-11-15T10:00:00.000Z', 'APPROVED', 'salary');
    tx('nov', 100, 'EXPENSE', '2026-11-30T18:00:00.000Z');
    tx('pend', 999, 'EXPENSE', '2026-12-03T10:00:00.000Z', 'PENDING');
    const body: any = await (await app.fetch(new Request('https://app.example/dashboard', { headers: { cookie: 'ep_session=s1' } }), env())).json();
    expect(body).toMatchObject({
      income: 90000, expenses: 600, // all-time fields are unchanged
      monthIncome: 50000, monthExpenses: 500, monthSaved: 49500, pendingCount: 1, pending: 1,
    });
  });
});

describe('agent basic mode uses IST days', () => {
  it('"today" totals include a payment made after midnight IST and the reply has no UTC label', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T06:00:00.000Z'));
    tx('late', 500, 'EXPENSE', LATE_NOV_UTC); // 01:00 IST on 1 Dec
    tx('nov', 100, 'EXPENSE', '2026-11-30T18:00:00.000Z'); // 23:30 IST on 30 Nov
    const res = await agentRequest(new Request('https://app.example/agent/chat', {
      method: 'POST', headers: { origin: 'https://app.example', 'content-type': 'application/json' }, body: JSON.stringify({ message: 'How much did I spend today?' }),
    }), { DB: db }, 'u1');
    const text = ((await res.json()) as any).text as string;
    expect(text).toContain('₹500.00 across 1 expenses');
    expect(text).not.toContain('UTC');
  });

  it('picks the marked or largest amount, not a count', () => {
    expect(basicIntent('Paid 2 friends 500 for dinner', [], new Date())).toMatchObject({ intent: 'expense', amount: 500 });
    expect(basicIntent('3 coffees ₹240', [], new Date())).toMatchObject({ amount: 240 });
    expect(basicIntent('Rs 90 for 2 samosas and 1000 thanks', [], new Date())).toMatchObject({ amount: 90 });
    expect(basicIntent('spent 120 on lunch', [], new Date())).toMatchObject({ amount: 120, description: 'Lunch' });
  });
});

describe('recurring detection uses IST days', () => {
  it('a duplicate charge just after midnight IST is the same day, not a 1-day gap', () => {
    const pay = (id: string, at: string) => ({ id, merchantKey: 'gym', merchantName: 'Gym', amount: 999, occurredAt: at });
    // 2026-09-30T19:00Z is 1 Oct 00:30 IST, the same Indian day as 2026-10-01T05:00Z.
    const item = detectSeries([
      pay('a', '2026-08-01T05:00:00.000Z'), pay('b', '2026-09-01T05:00:00.000Z'), pay('c', '2026-09-30T19:00:00.000Z'), pay('d', '2026-10-01T05:00:00.000Z'),
    ], new Date('2026-10-10T00:00:00Z'));
    expect(item).toMatchObject({ frequency: 'monthly', occurrences: 3 });
  });
});
