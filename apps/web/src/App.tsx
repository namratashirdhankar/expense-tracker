import { FormEvent, useEffect, useMemo, useState } from 'react';
import { api, bootstrap, downloadUrl, login } from './api';
import type { Bootstrap, Expense, User } from './types';
import './styles.css';

type Page = 'home' | 'manage' | 'transactions' | 'reports';
const emptyData: Bootstrap = { categories: [], tags: [], sources: [], expenses: [], categoryAnalysis: [] };
const money = (value: number | null | undefined) => value == null ? '-' : Number(value).toFixed(2);

export function App() {
  const [user, setUser] = useState<User | null>(() => JSON.parse(localStorage.getItem('expense-user') || 'null'));
  const [data, setData] = useState<Bootstrap>(emptyData);
  const [page, setPage] = useState<Page>('home');

  async function refresh(activeUser = user) {
    if (!activeUser) return;
    setData(await bootstrap(activeUser));
  }

  useEffect(() => { refresh(); }, [user?.id]);

  const categoryName = (id: string) => data.categories.find((category) => category.id === id)?.name || '';
  const tagName = (id: string) => data.tags.find((tag) => tag.id === id)?.name || '';
  const sourceName = (id: string | null) => id ? data.sources.find((source) => source.id === id)?.name || '' : '';
  const sortedExpenses = useMemo(() => [...data.expenses].sort((a, b) => `${b.expenseDate}${b.createdAt}`.localeCompare(`${a.expenseDate}${a.createdAt}`)), [data.expenses]);

  async function onLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const activeUser = await login(String(form.get('name')), String(form.get('email')));
    localStorage.setItem('expense-user', JSON.stringify(activeUser));
    setUser(activeUser);
    setPage('home');
  }

  async function submit(path: string, event: FormEvent<HTMLFormElement>, mapper: (form: FormData) => unknown) {
    event.preventDefault();
    if (!user) return;
    await api(path, { method: 'POST', body: JSON.stringify(mapper(new FormData(event.currentTarget))) }, user);
    event.currentTarget.reset();
    await refresh(user);
  }

  async function download(path: string, filename: string) {
    if (!user) return;
    const response = await fetch(downloadUrl(path), { headers: { 'x-user-id': user.id } });
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  if (!user) {
    return <main><Header /><section className="card"><h2>Login</h2><form onSubmit={onLogin}><label>Name <input name="name" defaultValue="Demo User" required /></label><label>Email <input name="email" type="email" defaultValue="demo@example.com" required /></label><button>Login</button></form></section></main>;
  }

  return <main>
    <Header />
    <nav className="tabs">{(['home', 'manage', 'transactions', 'reports'] as Page[]).map((item) => <button key={item} className={page === item ? 'active' : ''} onClick={() => setPage(item)}>{label(item)}</button>)}</nav>

    {page === 'home' && <>
      <section className="card hero-card"><div><h2>Add expense</h2><p className="muted">Enter amount and select subcategory. Category links automatically.</p></div><form onSubmit={(e) => submit('/expenses', e, (form) => ({ amount: Number(form.get('amount')), tagId: form.get('tagId'), sourceId: form.get('sourceId') || null, notes: form.get('notes') || null }))}><label>Amount <input name="amount" type="number" min="0.01" step="0.01" required /></label><label>Subcategory <select name="tagId" required>{data.tags.map((tag) => <option key={tag.id} value={tag.id}>{tag.name} ({categoryName(tag.categoryId)})</option>)}</select></label><label>Source <select name="sourceId"><option value="">None</option>{data.sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</select></label><label>Notes <textarea name="notes" rows={3} /></label><button>Add expense</button></form></section>
      <section className="card"><h2>Recent 5 expenses</h2><ExpenseTable expenses={sortedExpenses.slice(0, 5)} categoryName={categoryName} tagName={tagName} sourceName={sourceName} /></section>
    </>}

    {page === 'manage' && <>
      <div className="grid"><section className="card"><h2>Add category</h2><form onSubmit={(e) => submit('/categories', e, (form) => ({ name: form.get('name'), limitAmount: form.get('limitAmount') ? Number(form.get('limitAmount')) : null, isDefault: form.get('isDefault') === 'on' }))}><label>Name <input name="name" required /></label><label>Limit <input name="limitAmount" type="number" min="0" step="0.01" /></label><label className="inline"><input name="isDefault" type="checkbox" /> Default category</label><button>Add category</button></form></section><section className="card"><h2>Add tag / subcategory</h2><form onSubmit={(e) => submit('/tags', e, (form) => ({ categoryId: form.get('categoryId'), name: form.get('name'), limitAmount: form.get('limitAmount') ? Number(form.get('limitAmount')) : null }))}><label>Category <select name="categoryId">{data.categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label><label>Name <input name="name" required /></label><label>Limit <input name="limitAmount" type="number" min="0" step="0.01" /></label><button>Add subcategory</button></form></section><section className="card"><h2>Add source</h2><form onSubmit={(e) => submit('/sources', e, (form) => ({ name: form.get('name') }))}><label>Name <input name="name" required /></label><button>Add source</button></form></section></div>
      <div className="grid"><section className="card"><h2>Categories</h2><table><tbody>{data.categories.map((category) => <tr key={category.id}><td>{category.name}</td><td>{money(category.limitAmount)}</td><td>{category.isDefault ? 'Default' : ''}</td></tr>)}</tbody></table></section><section className="card"><h2>Tags</h2><table><tbody>{data.tags.map((tag) => <tr key={tag.id}><td>{tag.name}</td><td>{categoryName(tag.categoryId)}</td><td>{money(tag.limitAmount)}</td></tr>)}</tbody></table></section></div>
    </>}

    {page === 'transactions' && <section className="card"><h2>All expenses</h2><ExpenseTable expenses={sortedExpenses} categoryName={categoryName} tagName={tagName} sourceName={sourceName} /></section>}

    {page === 'reports' && <><section className="card"><h2>Category limit analysis</h2><table><thead><tr><th>Category</th><th>Limit</th><th>Spent</th><th>Remaining</th><th>Used</th></tr></thead><tbody>{data.categoryAnalysis.map((row) => <tr key={row.categoryId}><td>{row.categoryName}</td><td>{money(row.limitAmount)}</td><td>{money(row.spentAmount)}</td><td>{money(row.remainingAmount)}</td><td>{row.usedPercent == null ? '-' : `${row.usedPercent}%`}</td></tr>)}</tbody></table></section><section className="card"><h2>Export</h2><div className="actions"><button onClick={() => download('/exports/json', 'expenses.json')}>Export JSON</button><button onClick={() => download('/exports/excel', 'expenses.xls')}>Export Excel</button></div></section></>}
  </main>;
}

function Header() { return <header><h1>Expense Tracker</h1><p>Add transactions by amount and subcategory. Category is automatic.</p></header>; }
function label(page: Page) { return ({ home: 'Home', manage: 'Categories & Tags', transactions: 'All Expenses', reports: 'Reports & Export' })[page]; }
function ExpenseTable({ expenses, categoryName, tagName, sourceName }: { expenses: Expense[]; categoryName: (id: string) => string; tagName: (id: string) => string; sourceName: (id: string | null) => string }) { return <table><thead><tr><th>Date</th><th>Amount</th><th>Category</th><th>Subcategory</th><th>Source</th><th>Notes</th></tr></thead><tbody>{expenses.length ? expenses.map((expense) => <tr key={expense.id}><td>{expense.expenseDate}</td><td>{money(expense.amount)}</td><td>{categoryName(expense.categoryId)}</td><td>{tagName(expense.tagId)}</td><td>{sourceName(expense.sourceId)}</td><td>{expense.notes}</td></tr>) : <tr><td colSpan={6} className="empty">No expenses yet.</td></tr>}</tbody></table>; }
