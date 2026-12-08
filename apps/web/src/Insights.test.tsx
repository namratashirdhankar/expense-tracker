import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import Insights, { BudgetAlertsBanner, cashFlowSummary, changeText, compactMoney, niceCeil } from './Insights';

const jsonResponse = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const flow = (month: string, income: number, expense: number) => ({ month, income, expense, investments: 0, net: income - expense, savingsRate: income > 0 ? Math.round((income - expense) / income * 1000) / 10 : null });
const insights = {
  month: '2026-12', months: 6, activeMonths: 2, hasEnoughData: true,
  totals: { income: 200000, expense: 70000, net: 130000, savingsRate: 65 },
  thisMonth: flow('2026-12', 100000, 30000),
  cashFlow: [flow('2026-07', 0, 0), flow('2026-08', 0, 0), flow('2026-09', 0, 0), flow('2026-10', 0, 0), flow('2026-11', 100000, 40000), flow('2026-12', 100000, 30000)],
  categories: [{ categoryId: 'food', name: 'Food', icon: '🍔', current: 3000, previous: 2000, change: 1000, changePercent: 50 }],
  topMerchants: [{ merchantKey: 'zomato', name: 'Zomato', total: 125000, count: 4 }],
};
const netflix = { merchantKey: 'netflix', merchantName: 'Netflix', kind: 'subscription', frequency: 'monthly', amount: 649, averageAmount: 549, occurrences: 4, firstPaidAt: '2026-08-05T09:00:00Z', lastPaidAt: '2026-11-05T09:00:00Z', nextExpectedAt: '2026-12-05T09:00:00Z', status: 'active', category: null, priceIncrease: { from: 499, to: 649, percent: 30.1, at: '2026-11-05T09:00:00Z' } };

function mockApi(overrides: Record<string, unknown> = {}) {
  const calls: { method: string; url: string; body?: any }[] = [];
  let dismissed = false;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input); const method = String(init?.method || 'GET').toUpperCase();
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const path = url.replace(/^\./, '').split('?')[0];
    if (path in overrides) return jsonResponse(typeof overrides[path] === 'function' ? (overrides[path] as any)(url) : overrides[path]);
    if (path === '/insights') return jsonResponse(url.includes('months=12') ? { ...insights, months: 12 } : insights);
    if (path === '/recurring' && method === 'GET') return jsonResponse(dismissed
      ? { items: [], upcoming: [], priceIncreases: [], monthlyTotal: 0, upcomingTotal: 0, dismissed: [{ merchantKey: 'netflix', merchantName: 'Netflix', dismissedAt: '2026-12-07' }] }
      : { items: [netflix], upcoming: [netflix], priceIncreases: [netflix], monthlyTotal: 649, upcomingTotal: 649, dismissed: [] });
    if (path === '/recurring/dismissals' && method === 'POST') { dismissed = true; return jsonResponse({ ok: true }, 201); }
    if (path === '/recurring/dismissals/netflix' && method === 'DELETE') { dismissed = false; return jsonResponse({ ok: true }); }
    return jsonResponse({});
  }));
  return calls;
}

describe('insights helpers', () => {
  it('formats compact Indian amounts, nice axis maxima and summaries', () => {
    expect(compactMoney(125000)).toBe('₹1.3L');
    expect(compactMoney(45000)).toBe('₹45K');
    expect(compactMoney(20000000)).toBe('₹2Cr');
    expect(niceCeil(83000)).toBe(100000);
    expect(niceCeil(0)).toBe(1);
    expect(cashFlowSummary(insights.cashFlow)).toBe('Highest spending was in November 2026 (₹40,000). You earned more than you spent in every month with activity.');
    expect(changeText(insights.categories[0], 'Nov')).toBe('▲ Up 50% vs Nov (₹2,000)');
  });
});

describe('Insights screen', () => {
  it('shows savings rate, an accessible cash-flow chart with a table, categories, merchants and recurring payments', async () => {
    mockApi();
    render(<Insights onBack={() => {}} />);
    expect(screen.getByRole('status', { name: 'Loading insights' })).toBeInTheDocument();
    const summary = await screen.findByRole('region', { name: 'Summary' });
    expect(within(summary).getByText('70%')).toBeInTheDocument();
    const chart = screen.getByRole('group', { name: /Cash flow/ });
    expect(chart).toHaveAccessibleName(expect.stringContaining('Highest spending was in November 2026'));
    const nov = within(chart).getByRole('button', { name: 'November 2026: income ₹1,00,000, spent ₹40,000' });
    fireEvent.focus(nov);
    expect(screen.getByText(/Saved ₹60,000 \(60%\)/)).toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveTextContent('December 2026₹1,00,000₹30,00070%');
    expect(screen.getByText('▲ Up 50% vs Nov (₹2,000)')).toBeInTheDocument();
    expect(screen.getByText('₹1,25,000')).toBeInTheDocument();
    expect(await screen.findByText(/Price went up: Netflix ₹499 → ₹649/)).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'Upcoming bills' })).getByText(/Expected 5 Dec 2026/)).toBeInTheDocument();
  });

  it('switches to 12 months', async () => {
    const calls = mockApi();
    render(<Insights onBack={() => {}} />);
    await screen.findByRole('region', { name: 'Summary' });
    fireEvent.click(screen.getByRole('button', { name: '12 months' }));
    await waitFor(() => expect(calls.some(c => c.url.includes('/insights?months=12'))).toBe(true));
    expect(screen.getByRole('button', { name: '12 months' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows a friendly empty state when there is not enough data', async () => {
    const empty = { ...insights, activeMonths: 0, hasEnoughData: false, totals: { income: 0, expense: 0, net: 0, savingsRate: null }, thisMonth: flow('2026-12', 0, 0), cashFlow: insights.cashFlow.map(m => flow(m.month, 0, 0)), categories: [], topMerchants: [] };
    mockApi({ '/insights': empty, '/recurring': { items: [], upcoming: [], priceIncreases: [], monthlyTotal: 0, upcomingTotal: 0, dismissed: [] } });
    render(<Insights onBack={() => {}} />);
    expect(await screen.findByText('Not enough data yet')).toBeInTheDocument();
    expect(screen.getByText(/add a few months of transactions/)).toBeInTheDocument();
    expect(await screen.findByText(/No recurring payments detected yet/)).toBeInTheDocument();
  });

  it('dismisses a false-positive recurring payment and undoes it', async () => {
    const calls = mockApi();
    render(<Insights onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Netflix is not a recurring payment' }));
    await waitFor(() => expect(calls.find(c => c.method === 'POST' && c.url.endsWith('/recurring/dismissals'))?.body).toEqual({ merchantKey: 'netflix', merchantName: 'Netflix' }));
    const toast = await screen.findByRole('status', { name: 'Recurring payment hidden' });
    expect(await screen.findByText('Hidden (1)')).toBeInTheDocument();
    fireEvent.click(within(toast).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.some(c => c.method === 'DELETE' && c.url.endsWith('/recurring/dismissals/netflix'))).toBe(true));
    expect(await screen.findByRole('button', { name: 'Netflix is not a recurring payment' })).toBeInTheDocument();
  });
});

describe('budget alerts', () => {
  it('lists budgets at 80% and 100% on Home', async () => {
    mockApi({ '/budgets/alerts': { month: '2026-12', monthlyLimit: null, crossed: [], alerts: [
      { scope: 'category', categoryId: 'food', name: 'Food', spent: 1200, limit: 1000, percent: 120, level: 100, message: "You've used 120% of your Food budget — you're over budget." },
      { scope: 'category', categoryId: 'fun', name: 'Fun', spent: 850, limit: 1000, percent: 85, level: 80, message: "You've used 85% of your Fun budget." },
    ] } });
    render(<BudgetAlertsBanner refreshKey={1} onManage={() => {}} />);
    const banner = await screen.findByRole('region', { name: 'Budget alerts' });
    expect(within(banner).getByLabelText('2 budget alerts')).toBeInTheDocument();
    expect(banner).toHaveTextContent("You've used 85% of your Fun budget.");
  });

  it('asks for a monthly limit instead of showing a fake one, and toasts when a new expense crosses a budget threshold', async () => {
    const bootstrap = { user: { name: 'Namrata' }, categories: [{ id: 'food', name: 'Food', icon: '🍔', kind: 'expense', subcategories: [] }], friends: [], accounts: [], gmail: null };
    const created = { id: 'new1', amount: 150, type: 'EXPENSE', reviewStatus: 'APPROVED', description: 'Lunch', occurredAt: new Date().toISOString(), category: { id: 'food', name: 'Food' }, splits: [] };
    mockApi({
      '/bootstrap': bootstrap, '/review': [], '/transactions': [],
      '/dashboard': { income: 0, expenses: 700, investments: 0, saved: -700, receivable: 0, payable: 0, pending: 0, budget: null, monthExpenses: 700, budgetUsedPercent: 0 },
      '/budgets/alerts': (url: string) => ({ month: '2026-12', monthlyLimit: null, alerts: [], crossed: url.includes('transactionId=new1') ? [{ scope: 'category', categoryId: 'food', name: 'Food', spent: 850, limit: 1000, percent: 85, level: 80, message: "You've used 85% of your Food budget." }] : [] }),
    });
    const base = (fetch as any).getMockImplementation();
    (fetch as any).mockImplementation((input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/transactions') && init?.method === 'POST' ? jsonResponse(created, 201) : base(input, init));
    render(<App />);
    expect(await screen.findByText('Set a monthly limit', { selector: 'b' })).toBeInTheDocument();
    expect(screen.queryByText('₹80,000')).not.toBeInTheDocument();
    expect(screen.getByText(/Spent ₹700 this month/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Lunch' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'food' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }));
    const toast = await screen.findByRole('status', { name: 'Budget alert' });
    expect(toast).toHaveTextContent("You've used 85% of your Food budget.");
  });
});
