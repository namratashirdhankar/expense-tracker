// Insights: server-computed spending analytics for one user (all queries are scoped by user_id).
// - Cash flow: income vs personal expense (and investments) per month for the last 6 or 12 months.
// - Savings rate: (income − personal expense − investments) / income, per month and over the whole range.
// - Month-over-month spend by category: the selected month vs the month before.
// - Top merchants over the range.
// "Personal expense" = approved EXPENSE amounts + the user's own share of approved split (FRIEND_EXPENSE) expenses,
// the same definition the dashboard and category budgets use. Months are calendar months of occurred_at.
import { merchantKey } from './merchant';
import { currentMonth } from './user-features';
import { istMonthSql } from './ist';

type Row = Record<string, any>;

const round2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100;

/** Savings rate in percent with one decimal, or null when there is no income to save from. */
export function savingsRate(income: number, expense: number, investments = 0): number | null {
  if (!(income > 0)) return null;
  return Math.round(((income - expense - investments) / income) * 1000) / 10;
}

/** Percent change from previous to current (one decimal); null when there is nothing to compare against. */
export function percentChange(current: number, previous: number): number | null {
  if (!(previous > 0)) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export function shiftMonth(month: string, delta: number) {
  const [year, mon] = month.split('-').map(Number);
  const date = new Date(Date.UTC(year, mon - 1 + delta, 1));
  return date.toISOString().slice(0, 7);
}

/** The `count` months ending with `endMonth`, oldest first. */
export function monthRange(endMonth: string, count: number) {
  return Array.from({ length: count }, (_, i) => shiftMonth(endMonth, i - count + 1));
}

export type MonthFlow = { month: string; income: number; expense: number; investments: number; net: number; savingsRate: number | null };

export function buildCashFlow(months: string[], totals: { month: string; income?: number; expense?: number; investments?: number }[]): MonthFlow[] {
  const byMonth = new Map<string, { income: number; expense: number; investments: number }>();
  for (const row of totals) {
    const current = byMonth.get(row.month) || { income: 0, expense: 0, investments: 0 };
    current.income += Number(row.income || 0);
    current.expense += Number(row.expense || 0);
    current.investments += Number(row.investments || 0);
    byMonth.set(row.month, current);
  }
  return months.map(month => {
    const value = byMonth.get(month) || { income: 0, expense: 0, investments: 0 };
    const income = round2(value.income); const expense = round2(value.expense);
    const investments = round2(value.investments);
    return { month, income, expense, investments, net: round2(income - expense - investments), savingsRate: savingsRate(income, expense, investments) };
  });
}

export type CategoryRow = { month: string; categoryId: string | null; name: string | null; icon: string | null; amount: number };

export function buildCategoryComparison(rows: CategoryRow[], month: string) {
  const previousMonth = shiftMonth(month, -1);
  const map = new Map<string, { categoryId: string | null; name: string; icon: string | null; current: number; previous: number }>();
  for (const row of rows) {
    if (row.month !== month && row.month !== previousMonth) continue;
    const key = row.categoryId || 'uncategorized';
    const item = map.get(key) || { categoryId: row.categoryId, name: row.name || 'Uncategorized', icon: row.icon || null, current: 0, previous: 0 };
    if (row.month === month) item.current += Number(row.amount || 0); else item.previous += Number(row.amount || 0);
    map.set(key, item);
  }
  return [...map.values()]
    .map(item => ({ ...item, current: round2(item.current), previous: round2(item.previous), change: round2(item.current - item.previous), changePercent: percentChange(item.current, item.previous) }))
    .filter(item => item.current > 0 || item.previous > 0)
    .sort((a, b) => b.current - a.current || b.previous - a.previous || a.name.localeCompare(b.name));
}

export type MerchantRow = { merchant: string | null; merchantKey: string | null; description: string | null; amount: number };

export function buildTopMerchants(rows: MerchantRow[], limit = 5) {
  const map = new Map<string, { name: string; total: number; count: number }>();
  for (const row of rows) {
    const name = String(row.merchant || row.description || '').trim();
    const key = row.merchantKey || merchantKey(name);
    if (!key) continue;
    const item = map.get(key) || { name: name || key, total: 0, count: 0 };
    item.total += Number(row.amount || 0);
    item.count += 1;
    map.set(key, item);
  }
  return [...map.entries()]
    .map(([key, item]) => ({ merchantKey: key, name: item.name, total: round2(item.total), count: item.count }))
    .sort((a, b) => b.total - a.total || b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Personal spending rows: approved expenses plus the user's own share of approved split expenses. */
const personalSpendSql = `
  SELECT t.occurred_at, t.category_id, t.merchant, t.merchant_key, t.description, t.amount AS amount
  FROM transactions t
  WHERE t.user_id = ?1 AND t.review_status = 'APPROVED' AND t.type = 'EXPENSE' AND ${istMonthSql('t.occurred_at')} BETWEEN ?2 AND ?3
  UNION ALL
  SELECT t.occurred_at, t.category_id, t.merchant, t.merchant_key, t.description, ts.amount AS amount
  FROM transactions t JOIN transaction_splits ts ON ts.transaction_id = t.id AND ts.is_user = 1
  WHERE t.user_id = ?1 AND t.review_status = 'APPROVED' AND t.type = 'FRIEND_EXPENSE' AND ${istMonthSql('t.occurred_at')} BETWEEN ?2 AND ?3
`;

export async function insightsForUser(db: D1Database, userId: string, opts: { months?: number; month?: string } = {}) {
  const month = opts.month || currentMonth();
  const count = opts.months === 12 ? 12 : 6;
  const months = monthRange(month, count);
  const from = months[0];

  const [incomeRows, spendRows, categoryRows, merchantRows] = await Promise.all([
    db.prepare(`
      SELECT ${istMonthSql('occurred_at')} AS month,
        SUM(CASE WHEN type = 'INCOME' THEN amount ELSE 0 END) AS income,
        SUM(CASE WHEN type = 'INVESTMENT' THEN amount ELSE 0 END) AS investments
      FROM transactions
      WHERE user_id = ?1 AND review_status = 'APPROVED' AND type IN ('INCOME', 'INVESTMENT') AND ${istMonthSql('occurred_at')} BETWEEN ?2 AND ?3
      GROUP BY month
    `).bind(userId, from, month).all<Row>().then(r => r.results),
    db.prepare(`SELECT ${istMonthSql('occurred_at')} AS month, SUM(amount) AS expense FROM (${personalSpendSql}) GROUP BY month`)
      .bind(userId, from, month).all<Row>().then(r => r.results),
    db.prepare(`
      SELECT ${istMonthSql('p.occurred_at')} AS month, p.category_id AS categoryId, c.name, c.icon, SUM(p.amount) AS amount
      FROM (${personalSpendSql}) p LEFT JOIN categories c ON c.id = p.category_id AND c.user_id = ?1
      GROUP BY month, p.category_id
    `).bind(userId, shiftMonth(month, -1), month).all<Row>().then(r => r.results),
    db.prepare(`SELECT merchant, merchant_key AS merchantKey, description, amount FROM (${personalSpendSql})`)
      .bind(userId, from, month).all<Row>().then(r => r.results),
  ]);

  const cashFlow = buildCashFlow(months, [
    ...incomeRows.map(row => ({ month: row.month, income: row.income, investments: row.investments })),
    ...spendRows.map(row => ({ month: row.month, expense: row.expense })),
  ]);
  const totalIncome = round2(cashFlow.reduce((sum, m) => sum + m.income, 0));
  const totalExpense = round2(cashFlow.reduce((sum, m) => sum + m.expense, 0));
  const totalInvestments = round2(cashFlow.reduce((sum, m) => sum + m.investments, 0));
  const activeMonths = cashFlow.filter(m => m.income > 0 || m.expense > 0 || m.investments > 0).length;
  const thisMonth = cashFlow.at(-1)!;

  return {
    month,
    months: count,
    activeMonths,
    hasEnoughData: activeMonths >= 2,
    totals: { income: totalIncome, expense: totalExpense, investments: totalInvestments, net: round2(totalIncome - totalExpense - totalInvestments), savingsRate: savingsRate(totalIncome, totalExpense, totalInvestments) },
    thisMonth,
    cashFlow,
    categories: buildCategoryComparison(categoryRows.map(row => ({ month: row.month, categoryId: row.categoryId || null, name: row.name || null, icon: row.icon || null, amount: Number(row.amount) })), month),
    topMerchants: buildTopMerchants(merchantRows.map(row => ({ merchant: row.merchant, merchantKey: row.merchantKey, description: row.description, amount: Number(row.amount) }))),
  };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export const isAnalyticsPath = (path: string) => path === '/insights';

export async function analyticsRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  if (request.method.toUpperCase() !== 'GET') return json({ error: 'Method not allowed' }, 405);
  const url = new URL(request.url);
  const monthsParam = url.searchParams.get('months');
  if (monthsParam && monthsParam !== '6' && monthsParam !== '12') return json({ error: 'Choose 6 or 12 months.' }, 400);
  const month = url.searchParams.get('month') || undefined;
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: 'Month must look like 2026-12.' }, 400);
  return json(await insightsForUser(db, userId, { months: monthsParam === '12' ? 12 : 6, month }));
}
