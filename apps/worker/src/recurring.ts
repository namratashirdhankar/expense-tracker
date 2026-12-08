// Recurring payment detection: subscriptions, EMIs and bills found in the user's own spending history.
//
// A merchant is recurring when, for the same merchant key, at least 3 payments of a similar amount (±10% of each
// other) arrive at a regular interval (weekly, monthly or yearly). A higher payment that continues the same rhythm
// right after the stable series is treated as a price increase, not a new merchant. Detection is computed on read;
// only "this is not recurring" dismissals are stored (migration 0015).
import { merchantKey, normalizeMerchant } from './merchant';
import { IST_OFFSET_MINUTES } from './ist';

type Row = Record<string, any>;

export type Frequency = 'weekly' | 'monthly' | 'yearly';
export type RecurringKind = 'subscription' | 'emi' | 'bill';
export type Payment = { id: string; merchantKey: string; merchantName: string; amount: number; occurredAt: string; category?: string | null; description?: string | null };
export type RecurringItem = {
  merchantKey: string;
  merchantName: string;
  kind: RecurringKind;
  frequency: Frequency;
  amount: number;
  averageAmount: number;
  occurrences: number;
  firstPaidAt: string;
  lastPaidAt: string;
  nextExpectedAt: string;
  status: 'active' | 'overdue';
  category: string | null;
  priceIncrease: { from: number; to: number; percent: number; at: string } | null;
};

const DAY = 86_400_000;
export const AMOUNT_TOLERANCE = 0.10;
export const MIN_OCCURRENCES = 3;

/** Allowed gaps (days) between consecutive payments, and how late a payment can be before it counts as overdue. */
const FREQUENCIES: { frequency: Frequency; min: number; max: number; grace: number }[] = [
  { frequency: 'weekly', min: 6, max: 8, grace: 3 },
  { frequency: 'monthly', min: 26, max: 35, grace: 7 },
  { frequency: 'yearly', min: 350, max: 380, grace: 30 },
];

const round2 = (value: number) => Math.round(value * 100) / 100;
// Calendar day number in IST, so two payments on the same Indian day collapse into one.
const dayOf = (iso: string) => Math.floor((new Date(iso).getTime() + IST_OFFSET_MINUTES * 60000) / DAY);
export const similarAmount = (a: number, b: number) => Math.abs(a - b) <= AMOUNT_TOLERANCE * Math.max(a, b);

/** The frequency every gap fits into, or null when the rhythm is irregular. */
export function classifyGaps(gaps: number[]): (typeof FREQUENCIES)[number] | null {
  if (!gaps.length) return null;
  return FREQUENCIES.find(f => gaps.every(gap => gap >= f.min && gap <= f.max)) || null;
}

/** Adds one period, keeping the day of month (clamped: 31 Jan + 1 month = 28/29 Feb). */
export function addPeriod(iso: string, frequency: Frequency) {
  const date = new Date(iso);
  if (frequency === 'weekly') return new Date(date.getTime() + 7 * DAY).toISOString();
  const months = frequency === 'monthly' ? 1 : 12;
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1, date.getUTCHours(), date.getUTCMinutes()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return target.toISOString();
}

const EMI = /\b(emis?|loans?|instal+ments?|finance|finserv|nbfc|bajaj ?fin\w*|home ?credit|mortgage)\b/i;
const BILL = /\b(electric\w*|power|bescom|tata ?power|adani|msedcl|broadband|internet|fib(?:er|re)\w*|airtel|jio|vodafone|vi|bsnl|postpaid|recharge|dth|tata ?play|water|gas|piped|rent|maintenance|society|insurance|lic|premium|utilit\w*|bills?)\b/i;

export function classifyKind(...texts: (string | null | undefined)[]): RecurringKind {
  const text = texts.filter(Boolean).join(' ');
  if (EMI.test(text)) return 'emi';
  if (BILL.test(text)) return 'bill';
  return 'subscription';
}

/** Finds the recurring series (if any) in one merchant's payments. Payments may be in any order. */
export function detectSeries(payments: Payment[], now = new Date()): RecurringItem | null {
  const sorted = [...payments].filter(p => p.amount > 0 && !Number.isNaN(new Date(p.occurredAt).getTime()))
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  if (sorted.length < MIN_OCCURRENCES) return null;

  // Largest group of mutually similar amounts (ties: the most recent group).
  let best: Payment[] = [];
  for (const anchor of sorted) {
    const group = sorted.filter(p => similarAmount(p.amount, anchor.amount));
    if (group.length > best.length || (group.length === best.length && group.at(-1)!.occurredAt > (best.at(-1)?.occurredAt || ''))) best = group;
  }
  // Several payments on the same day are one charge split up or a duplicate, not a rhythm: keep one per day.
  const series = best.filter((p, i) => i === 0 || dayOf(p.occurredAt) !== dayOf(best[i - 1].occurredAt));
  if (series.length < MIN_OCCURRENCES) return null;

  const gaps = series.slice(1).map((p, i) => dayOf(p.occurredAt) - dayOf(series[i].occurredAt));
  const rhythm = classifyGaps(gaps);
  if (!rhythm) return null;

  // Price increase: payments after the stable series that keep the rhythm at a higher amount.
  let priceIncrease: RecurringItem['priceIncrease'] = null;
  let last = series.at(-1)!;
  for (const later of sorted.filter(p => p.occurredAt > last.occurredAt)) {
    const gap = dayOf(later.occurredAt) - dayOf(last.occurredAt);
    if (gap < rhythm.min || gap > rhythm.max || later.amount <= last.amount || later.amount > last.amount * 3) continue;
    priceIncrease = { from: last.amount, to: later.amount, percent: 0, at: later.occurredAt };
    series.push(later);
    last = later;
  }
  // A small increase inside the ±10% band still counts when the latest payment is above the one before it.
  if (!priceIncrease && series.length >= 2) {
    const previous = series.at(-2)!;
    if (last.amount > previous.amount + 0.5) priceIncrease = { from: previous.amount, to: last.amount, percent: 0, at: last.occurredAt };
  }
  if (priceIncrease) priceIncrease.percent = Math.round(((priceIncrease.to - priceIncrease.from) / priceIncrease.from) * 1000) / 10;

  const nextExpectedAt = addPeriod(last.occurredAt, rhythm.frequency);
  const overdue = dayOf(now.toISOString()) > dayOf(nextExpectedAt) + rhythm.grace;
  const amounts = series.map(p => p.amount);
  return {
    merchantKey: last.merchantKey,
    merchantName: last.merchantName,
    kind: classifyKind(last.merchantName, last.category, last.description),
    frequency: rhythm.frequency,
    amount: round2(last.amount),
    averageAmount: round2(amounts.reduce((sum, a) => sum + a, 0) / amounts.length),
    occurrences: series.length,
    firstPaidAt: series[0].occurredAt,
    lastPaidAt: last.occurredAt,
    nextExpectedAt,
    status: overdue ? 'overdue' : 'active',
    category: last.category || null,
    priceIncrease,
  };
}

/** Groups payments by merchant key and detects every recurring series. */
export function detectRecurring(payments: Payment[], now = new Date()) {
  const groups = new Map<string, Payment[]>();
  for (const payment of payments) {
    if (!payment.merchantKey) continue;
    const list = groups.get(payment.merchantKey) || [];
    list.push(payment);
    groups.set(payment.merchantKey, list);
  }
  const items: RecurringItem[] = [];
  for (const list of groups.values()) {
    const item = detectSeries(list, now);
    if (item) items.push(item);
  }
  return items.sort((a, b) => a.nextExpectedAt.localeCompare(b.nextExpectedAt));
}

const monthlyEquivalent = (item: RecurringItem) => item.frequency === 'weekly' ? item.amount * 52 / 12 : item.frequency === 'yearly' ? item.amount / 12 : item.amount;

/** The user's spending payments (their own share of split expenses), with merchant keys filled for older rows. */
async function paymentsForUser(db: D1Database, userId: string): Promise<Payment[]> {
  const rows = (await db.prepare(`
    SELECT t.id, t.merchant, t.merchant_key AS merchantKey, t.description, t.occurred_at AS occurredAt, c.name AS category,
      CASE WHEN t.type = 'FRIEND_EXPENSE'
        THEN COALESCE((SELECT ts.amount FROM transaction_splits ts WHERE ts.transaction_id = t.id AND ts.is_user = 1), t.amount)
        ELSE t.amount END AS amount
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = ? AND t.type IN ('EXPENSE', 'FRIEND_EXPENSE') AND t.review_status IN ('APPROVED', 'PENDING')
    ORDER BY t.occurred_at
  `).bind(userId).all<Row>()).results;
  return rows.map(row => {
    const normalized = row.merchant ? { name: String(row.merchant), key: merchantKey(String(row.merchant)) } : normalizeMerchant(row.description);
    return {
      id: String(row.id),
      merchantKey: String(row.merchantKey || normalized.key || ''),
      merchantName: normalized.name || String(row.description || 'Unknown'),
      amount: Number(row.amount) || 0,
      occurredAt: String(row.occurredAt),
      category: row.category || null,
      description: row.description || null,
    };
  });
}

export async function recurringForUser(db: D1Database, userId: string, now = new Date()) {
  const [payments, dismissedRows] = await Promise.all([
    paymentsForUser(db, userId),
    db.prepare('SELECT merchant_key AS merchantKey, merchant_name AS merchantName, dismissed_at AS dismissedAt FROM recurring_dismissals WHERE user_id = ? ORDER BY dismissed_at DESC')
      .bind(userId).all<Row>().then(result => result.results),
  ]);
  const dismissedKeys = new Set(dismissedRows.map(row => String(row.merchantKey)));
  const all = detectRecurring(payments, now);
  const items = all.filter(item => !dismissedKeys.has(item.merchantKey));
  const horizon = new Date(now.getTime() + 30 * DAY).toISOString();
  const upcoming = items.filter(item => item.status === 'active' && item.nextExpectedAt <= horizon);
  return {
    items,
    upcoming,
    priceIncreases: items.filter(item => item.priceIncrease),
    monthlyTotal: round2(items.filter(item => item.status === 'active').reduce((sum, item) => sum + monthlyEquivalent(item), 0)),
    upcomingTotal: round2(upcoming.reduce((sum, item) => sum + item.amount, 0)),
    dismissed: dismissedRows.map(row => ({ merchantKey: String(row.merchantKey), merchantName: row.merchantName || String(row.merchantKey), dismissedAt: row.dismissedAt })),
  };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

const dismissalPath = /^\/recurring\/dismissals\/([^/]+)$/;
export const isRecurringPath = (path: string) => path === '/recurring' || path === '/recurring/dismissals' || dismissalPath.test(path);

export async function recurringRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  const path = new URL(request.url).pathname;
  const method = request.method.toUpperCase();
  if (path === '/recurring' && method === 'GET') return json(await recurringForUser(db, userId));
  if (path === '/recurring/dismissals' && method === 'POST') {
    const body: any = await request.json().catch(() => ({}));
    const key = String(body?.merchantKey || '').trim().slice(0, 80);
    if (!key) return json({ error: 'Choose which payment is not recurring.' }, 400);
    const name = body?.merchantName == null ? null : String(body.merchantName).trim().slice(0, 80) || null;
    await db.prepare(`
      INSERT INTO recurring_dismissals (user_id, merchant_key, merchant_name, dismissed_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, merchant_key) DO UPDATE SET merchant_name = excluded.merchant_name, dismissed_at = excluded.dismissed_at
    `).bind(userId, key, name, new Date().toISOString()).run();
    return json({ ok: true, merchantKey: key }, 201);
  }
  const dismissal = path.match(dismissalPath);
  if (dismissal && method === 'DELETE') {
    const key = decodeURIComponent(dismissal[1]);
    const result = await db.prepare('DELETE FROM recurring_dismissals WHERE user_id = ? AND merchant_key = ?').bind(userId, key).run();
    if (!result.meta?.changes) return json({ error: 'Nothing to restore.' }, 404);
    return json({ ok: true, merchantKey: key });
  }
  return json({ error: 'Method not allowed' }, 405);
}
