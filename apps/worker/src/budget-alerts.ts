// Budget alerts at 80% and 100% of a budget (category budgets and the overall monthly spending limit).
// - GET /budgets/alerts: every budget at or above 80% this month (for the Home banner and nav badge).
// - GET /budgets/alerts?transactionId=…: also which thresholds that one transaction crossed (for the "You've used
//   85% of your Food budget" toast after adding or approving it).
import { categoryBudgets, currentMonth } from './user-features';
import { istMonthSql } from './ist';

type Row = Record<string, any>;
export type Level = 80 | 100;
export const THRESHOLDS: Level[] = [100, 80];

const round2 = (value: number) => Math.round((Number(value) || 0) * 100) / 100;
export const percentUsed = (spent: number, limit: number) => limit > 0 ? Math.round((spent / limit) * 100) : 0;

/** The highest threshold reached at this percentage, or null below 80%. */
export function levelFor(percent: number): Level | null {
  return THRESHOLDS.find(t => percent >= t) || null;
}

/** The highest threshold passed when spending moved from `before` to `after` (both amounts), or null. */
export function crossedLevel(before: number, after: number, limit: number): Level | null {
  if (!(limit > 0) || after <= before) return null;
  return THRESHOLDS.find(t => (before / limit) * 100 < t && (after / limit) * 100 >= t) || null;
}

export function alertMessage(name: string, percent: number, scope: 'category' | 'overall') {
  const what = scope === 'overall' ? 'monthly spending limit' : `${name} budget`;
  return percent >= 100 ? `You've used ${percent}% of your ${what} — you're over budget.` : `You've used ${percent}% of your ${what}.`;
}

export type BudgetAlert = { scope: 'category' | 'overall'; categoryId: string | null; name: string; spent: number; limit: number; percent: number; level: Level; message: string };

function alert(scope: 'category' | 'overall', categoryId: string | null, name: string, spent: number, limit: number): BudgetAlert | null {
  const percent = percentUsed(spent, limit);
  const level = levelFor(percent);
  return level ? { scope, categoryId, name, spent: round2(spent), limit, percent, level, message: alertMessage(name, percent, scope) } : null;
}

async function monthSpend(db: D1Database, userId: string, month: string) {
  const row = await db.prepare(`
    SELECT COALESCE((SELECT SUM(amount) FROM transactions WHERE user_id = ?1 AND review_status = 'APPROVED' AND type = 'EXPENSE' AND ${istMonthSql('occurred_at')} = ?2), 0)
      + COALESCE((SELECT SUM(ts.amount) FROM transaction_splits ts JOIN transactions t ON t.id = ts.transaction_id
          WHERE t.user_id = ?1 AND t.review_status = 'APPROVED' AND t.type = 'FRIEND_EXPENSE' AND ts.is_user = 1 AND ${istMonthSql('t.occurred_at')} = ?2), 0) AS spent
  `).bind(userId, month).first<Row>();
  return round2(row?.spent);
}

async function monthlyLimit(db: D1Database, userId: string) {
  const row = await db.prepare('SELECT monthly_spending_limit AS v FROM user_settings WHERE user_id = ?').bind(userId).first<Row>();
  return row?.v == null ? null : Number(row.v);
}

export async function budgetAlertsForUser(db: D1Database, userId: string, transactionId?: string | null, month = currentMonth()) {
  const [{ budgets }, limit, spent] = await Promise.all([categoryBudgets(db, userId, month), monthlyLimit(db, userId), monthSpend(db, userId, month)]);
  const alerts: BudgetAlert[] = [];
  const overall = limit ? alert('overall', null, 'Monthly spending limit', spent, limit) : null;
  if (overall) alerts.push(overall);
  for (const budget of budgets) {
    const item = alert('category', budget.categoryId, budget.name, budget.spent, budget.limit);
    if (item) alerts.push(item);
  }
  alerts.sort((a, b) => b.percent - a.percent);

  const crossed: BudgetAlert[] = [];
  if (transactionId) {
    // Only an approved spend in this month moves this month's budgets.
    const tx = await db.prepare(`
      SELECT t.category_id AS categoryId, ${istMonthSql('t.occurred_at')} AS month,
        CASE WHEN t.type = 'FRIEND_EXPENSE'
          THEN COALESCE((SELECT ts.amount FROM transaction_splits ts WHERE ts.transaction_id = t.id AND ts.is_user = 1), 0)
          ELSE t.amount END AS share
      FROM transactions t
      WHERE t.id = ? AND t.user_id = ? AND t.review_status = 'APPROVED' AND t.type IN ('EXPENSE', 'FRIEND_EXPENSE')
    `).bind(transactionId, userId).first<Row>();
    const share = Number(tx?.share || 0);
    if (tx && tx.month === month && share > 0) {
      const budget = budgets.find(b => b.categoryId === tx.categoryId);
      if (budget && crossedLevel(budget.spent - share, budget.spent, budget.limit)) {
        const item = alert('category', budget.categoryId, budget.name, budget.spent, budget.limit);
        if (item) crossed.push(item);
      }
      if (limit && overall && crossedLevel(spent - share, spent, limit)) crossed.push(overall);
    }
  }
  return {
    month,
    monthlyLimit: limit ? { limit, spent, percent: percentUsed(spent, limit), remaining: round2(limit - spent) } : null,
    alerts,
    crossed,
  };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export const isBudgetAlertsPath = (path: string) => path === '/budgets/alerts';

export async function budgetAlertsRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  if (request.method.toUpperCase() !== 'GET') return json({ error: 'Method not allowed' }, 405);
  const transactionId = new URL(request.url).searchParams.get('transactionId');
  return json(await budgetAlertsForUser(db, userId, transactionId));
}
