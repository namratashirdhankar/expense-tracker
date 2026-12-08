import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { TagInput, TagSpending, TransactionTagEditor, normalizeTag, resetTagStore } from './Tags';

const jsonResponse = (body: unknown, status = 200) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: () => Promise.resolve(body) } as Response);

let tagState: any;
let failPut = false;
const calls = () => (fetch as any).mock.calls.map(([url, init]: any[]) => [String(url), init?.method || 'GET', init?.body]);

beforeEach(() => {
  resetTagStore();
  failPut = false;
  tagState = { tags: [{ id: 'g', name: 'goa-trip', count: 1 }, { id: 'w', name: 'work', count: 0 }], assignments: { t2: ['goa-trip'] } };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).split('?')[0]; const method = String(init?.method || 'GET').toUpperCase();
    if (url.endsWith('/tags') && method === 'GET') return jsonResponse(tagState);
    if (url.endsWith('/tags/summary')) return jsonResponse({ tag: 'goa-trip', count: 2, pending: 1, expenses: 2400, income: 0, investments: 0, byCategory: [{ categoryId: 'food', name: 'Food', icon: '🍔', amount: 2400 }] });
    if (/\/transactions\/[^/]+\/tags$/.test(url) && method === 'PUT') {
      if (failPut) return jsonResponse({ error: 'A transaction can have at most 10 tags.' }, 400);
      const id = url.split('/transactions/')[1].split('/tags')[0];
      const tags = JSON.parse(String(init?.body)).tags;
      tagState = { ...tagState, assignments: { ...tagState.assignments, [id]: tags } };
      return jsonResponse({ transactionId: id, tags });
    }
    if (url.endsWith('/bootstrap')) return jsonResponse({ user: { name: 'N' }, categories: [{ id: 'food', name: 'Food', icon: '🍔', kind: 'expense', subcategories: [] }], friends: [], accounts: [], gmail: null });
    if (url.endsWith('/dashboard')) return jsonResponse({ income: 0, expenses: 0, investments: 0, saved: 0, receivable: 0, payable: 0, pending: 0, budget: 80000, budgetUsedPercent: 0 });
    if (url.endsWith('/review')) return jsonResponse([]);
    if (url.endsWith('/transactions') && method === 'GET') return jsonResponse([
      { id: 't1', amount: 100, type: 'EXPENSE', reviewStatus: 'APPROVED', description: 'Chai', merchant: 'Chai Point', occurredAt: '2026-11-01T10:00:00Z', splits: [] },
      { id: 't2', amount: 2400, type: 'EXPENSE', reviewStatus: 'APPROVED', description: 'Dinner at Toit', merchant: 'Toit', occurredAt: '2026-11-02T10:00:00Z', splits: [] },
    ]);
    if (url.endsWith('/transactions') && method === 'POST') return jsonResponse({ id: 'new1', amount: 50, type: 'EXPENSE', reviewStatus: 'APPROVED', description: 'Snacks', occurredAt: '2026-11-03T10:00:00Z', splits: [] }, 201);
    return jsonResponse({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Harness({ initial = [] as string[] }) {
  const [tags, setTags] = useState<string[]>(initial);
  return <><TagInput value={tags} onChange={setTags} /><output data-testid="value">{tags.join(',')}</output></>;
}

describe('normalizeTag', () => {
  it('matches the Worker rules', () => {
    expect(normalizeTag('#Goa Trip')).toBe('goa-trip');
    expect(normalizeTag(' ##work_travel!! ')).toBe('work-travel');
    expect(normalizeTag('!!!')).toBe('');
  });
});

describe('TagInput', () => {
  it('adds tags with Enter and comma, removes with the × button and Backspace', () => {
    render(<Harness />);
    const input = screen.getByRole('combobox', { name: 'Tags' });
    fireEvent.change(input, { target: { value: '#Goa Trip' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.change(input, { target: { value: 'friends,' } });
    expect(screen.getByTestId('value')).toHaveTextContent('goa-trip,friends');
    fireEvent.click(screen.getByRole('button', { name: 'Remove tag goa-trip' }));
    expect(screen.getByTestId('value')).toHaveTextContent(/^friends$/);
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.getByTestId('value')).toHaveTextContent(/^$/);
    fireEvent.change(input, { target: { value: '!!!' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByText(/Use letters, numbers or dashes/)).toBeInTheDocument();
  });

  it('keeps focus on Tab only when Tab added a tag', () => {
    render(<Harness />);
    const input = screen.getByRole('combobox', { name: 'Tags' });
    fireEvent.change(input, { target: { value: 'work' } });
    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(false); // added: default prevented
    expect(screen.getByTestId('value')).toHaveTextContent('work');
    fireEvent.change(input, { target: { value: '!!!' } });
    expect(fireEvent.keyDown(input, { key: 'Tab' })).toBe(true); // nothing added: Tab moves focus as usual
  });

  it('fetches /tags once, not on every remount', async () => {
    const { unmount } = render(<Harness />);
    await waitFor(() => expect(calls().filter(([u]: any) => u.endsWith('/tags'))).toHaveLength(1));
    unmount(); render(<Harness />); render(<Harness />);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(calls().filter(([u]: any) => u.endsWith('/tags'))).toHaveLength(1);
  });

  it('autocompletes existing tags with the keyboard', async () => {
    render(<Harness />);
    const input = screen.getByRole('combobox', { name: 'Tags' });
    await waitFor(() => expect(calls().some(([u]: any) => u.endsWith('/tags'))).toBe(true));
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'go' } });
    const list = await screen.findByRole('listbox', { name: 'Existing tags' });
    expect(within(list).getByRole('option', { name: '#goa-trip' })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveAttribute('aria-activedescendant');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('value')).toHaveTextContent('goa-trip');
  });
});

describe('TransactionTagEditor', () => {
  it('saves tags for a transaction', async () => {
    render(<TransactionTagEditor transactionId="t1" />);
    fireEvent.click(await screen.findByRole('button', { name: '＋ Add tag' }));
    const input = screen.getByRole('combobox', { name: 'Tags' });
    fireEvent.change(input, { target: { value: 'work' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Save tags' }));
    await waitFor(() => expect(calls()).toContainEqual([expect.stringContaining('/transactions/t1/tags'), 'PUT', JSON.stringify({ tags: ['work'] })]));
    expect(await screen.findByText('#work')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit tags' })).toBeInTheDocument();
  });

  it('keeps the editor open with a friendly error when saving fails', async () => {
    failPut = true;
    render(<TransactionTagEditor transactionId="t1" />);
    fireEvent.click(await screen.findByRole('button', { name: '＋ Add tag' }));
    const input = screen.getByRole('combobox', { name: 'Tags' });
    fireEvent.change(input, { target: { value: 'work' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Save tags' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('at most 10 tags');
    expect(screen.getByRole('button', { name: 'Save tags' })).toBeEnabled();
  });
});

describe('TagSpending', () => {
  it('shows an empty state without tags, and a total per tag', async () => {
    tagState = { tags: [], assignments: {} };
    const { unmount } = render(<TagSpending />);
    expect(await screen.findByText(/to see its total here/)).toBeInTheDocument();
    unmount(); resetTagStore();
    tagState = { tags: [{ id: 'g', name: 'goa-trip', count: 2 }], assignments: { t2: ['goa-trip'] } };
    const onShow = vi.fn();
    render(<TagSpending onShowTransactions={onShow} />);
    fireEvent.click(await screen.findByRole('button', { name: /#goa-trip/ }));
    expect(await screen.findByText('Spent on #goa-trip')).toBeInTheDocument();
    expect(screen.getAllByText('₹2,400').length).toBeGreaterThan(0);
    expect(screen.getByText(/1 waiting in Review/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See #goa-trip transactions →' }));
    expect(onShow).toHaveBeenCalledWith('goa-trip');
  });
});

describe('tags in the app', () => {
  it('filters the transaction list by tag', async () => {
    render(<App />);
    const nav = within(await screen.findByRole('navigation', { name: 'Main navigation' }));
    fireEvent.click(nav.getByRole('button', { name: /Transactions/ }));
    expect(screen.getByText('Chai Point')).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText('Filter by tag'), { target: { value: 'goa-trip' } });
    expect(screen.queryByText('Chai Point')).not.toBeInTheDocument();
    expect(screen.getByText('Toit')).toBeInTheDocument();
  });

  it('saves tags chosen on the Add form', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add transaction' }));
    fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Snacks' } });
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: 'food' } });
    const tags = screen.getByRole('combobox', { name: 'Tags (optional)' });
    fireEvent.change(tags, { target: { value: 'goa-trip' } });
    fireEvent.keyDown(tags, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Save transaction' }));
    await waitFor(() => expect(calls()).toContainEqual([expect.stringContaining('/transactions/new1/tags'), 'PUT', JSON.stringify({ tags: ['goa-trip'] })]));
  });
});
