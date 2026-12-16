import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Chat from './Chat';

const conversation = 'ad894bf9-df61-41bf-aefb-134dd2528cc9';
const storageKey = 'expensepilot.agent.conversation';
const response = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));
const view = (text: string, pending: unknown[] = []) => ({ messages: [{ id: 'answer', role: 'assistant', content: text }], pending });
const create = { interruptId: 'interrupt-create', callId: 'call-create', tool: 'create_transaction', args: { amount: 420, description: 'Swiggy dinner', type: 'EXPENSE', occurredAt: '2026-12-07T13:00:00+05:30', categoryId: 'food', accountId: 'card' } };
const update = { interruptId: 'interrupt-update', callId: 'call-update', tool: 'update_transaction', args: { id: 'transaction-1', version: 3, amount: 450, description: 'Dinner corrected' } };
const deletion = { interruptId: 'interrupt-delete', callId: 'call-delete', tool: 'delete_transaction', args: { id: 'transaction-1', version: 3 } };
const bootstrap = { categories: [{ id: 'food', name: 'Food', subcategories: [] }], accounts: [{ id: 'card', name: 'HDFC card' }] };
const target = { id: 'transaction-1', description: 'Swiggy dinner', amount: 420, version: 3, occurredAt: '2026-12-06T12:00:00Z', category: { name: 'Food' } };
let route: (path: string, body?: any) => Promise<Response>;

beforeEach(() => {
  sessionStorage.clear();
  route = (path) => {
    if (path === '/agent/status') return response({ provider: 'platform', configured: true });
    if (path === '/agent/platform/conversations') return response({ id: conversation, agent_id: 'expensepilot' }, 201);
    if (path.endsWith('/messages') && path.includes('/conversations/')) return response(view('Your previous conversation.'));
    if (path === '/bootstrap') return response(bootstrap);
    if (path === '/agent/transactions/transaction-1') return response(target);
    throw new Error(`Unexpected request ${path}`);
  };
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost/').pathname;
    return route(path, init?.body ? JSON.parse(String(init.body)) : undefined);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function send(message = 'Add Swiggy dinner for 420 rupees') {
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message the expense assistant' })).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the expense assistant' }), { target: { value: message } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
}
function requests(path: string) {
  return (fetch as any).mock.calls.filter(([input]: any[]) => String(input).endsWith(path));
}
function withMessages(result: unknown) {
  const base = route;
  route = (path, body) => path === '/agent/platform/messages' ? response(result) : base(path, body);
}

it('creates a platform conversation and sends its domain and authenticated-session requests', async () => {
  withMessages(view('You spent ₹800 last month.'));
  render(<Chat onBack={() => {}} />);
  await send('How much did I spend last month?');
  expect(await screen.findByText('You spent ₹800 last month.')).toBeInTheDocument();
  const requestBody = JSON.parse(requests('/agent/platform/messages')[0][1].body);
  expect(requestBody).toEqual({ requestId: expect.any(String), conversationId: conversation, text: 'How much did I spend last month?' });
  expect(JSON.parse(requests('/agent/platform/conversations')[0][1].body)).toEqual({ agent: 'expensepilot' });
  expect(sessionStorage.getItem(storageKey)).toBe(conversation);
  expect(requests('/agent/platform/messages')[0][1].headers).not.toHaveProperty('authorization');
});

it('shows a readable create proposal and saves only on explicit approval', async () => {
  withMessages(view('Please check this transaction.', [create]));
  const base = route;
  route = (path, body) => path.includes('/approvals/') ? response(view('Transaction saved.')) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send();
  const card = await screen.findByRole('region', { name: 'Review transaction change' });
  expect(within(card).getByText('₹420')).toBeInTheDocument();
  expect(await within(card).findByText('HDFC card')).toBeInTheDocument();
  expect(within(card).getByText('Food')).toBeInTheDocument();
  expect(screen.getByRole('textbox')).toBeDisabled();
  expect(requests(`/agent/platform/approvals/${conversation}`)).toHaveLength(0);
  fireEvent.click(within(card).getByRole('button', { name: 'Confirm & save' }));
  expect(await screen.findByText('Transaction saved.')).toBeInTheDocument();
  expect(JSON.parse(requests(`/agent/platform/approvals/${conversation}`)[0][1].body)).toEqual({ requestId: expect.any(String), interruptId: 'interrupt-create', callId: 'call-create', approved: true });
  expect(screen.queryByRole('region', { name: 'Review transaction change' })).not.toBeInTheDocument();
});

it('shows the original record and changed fields before update approval', async () => {
  withMessages(view('Review the correction.', [update]));
  const base = route;
  route = (path, body) => path.includes('/approvals/') ? response(view('Transaction updated.')) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('Change the dinner amount to 450');
  const card = await screen.findByRole('region', { name: 'Review transaction change' });
  expect(await within(card).findAllByText('Swiggy dinner')).toHaveLength(2);
  expect(within(within(card).getByText('Description').parentElement!).getByText('Swiggy dinner')).toHaveClass('before-value');
  const amountRow = within(card).getByText('Amount').parentElement!;
  expect(await within(amountRow).findByText('₹420')).toHaveClass('before-value');
  expect(within(amountRow).getByText('₹450')).toHaveClass('after-value');
  expect(within(card).getByText('Dinner corrected')).toHaveClass('after-value');
  fireEvent.click(within(card).getByRole('button', { name: 'Confirm changes' }));
  expect(await screen.findByText('Transaction updated.')).toBeInTheDocument();
});

it('shows an existing subcategory will be cleared when changing its category', async () => {
  withMessages(view('Review the correction.', [{ ...update, args: { id: 'transaction-1', version: 3, categoryId: 'travel' } }]));
  const base = route;
  route = (path, body) => path === '/agent/transactions/transaction-1'
    ? response({ ...target, categoryId: 'food', subcategoryId: 'dining', subcategory: { id: 'dining', name: 'Dining' } })
    : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('Change the category');
  const card = await screen.findByRole('region', { name: 'Review transaction change' });
  const row = await within(card).findByText('Subcategory');
  expect(within(row.parentElement!).getByText('Dining')).toHaveClass('before-value');
  expect(within(row.parentElement!).getByText('None')).toHaveClass('after-value');
});

it('requires a separate deletion confirmation and identifies the affected transaction', async () => {
  withMessages(view('Review this deletion.', [deletion]));
  const base = route;
  route = (path, body) => path.includes('/approvals/') ? response(view('Transaction deleted.')) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('Delete the Swiggy dinner transaction');
  const card = await screen.findByRole('region', { name: 'Review transaction change' });
  expect(await within(card).findByText('Swiggy dinner')).toBeInTheDocument();
  expect(within(card).getByText('₹420')).toBeInTheDocument();
  expect(screen.queryByText('Transaction deleted.')).not.toBeInTheDocument();
  fireEvent.click(within(card).getByRole('button', { name: 'Confirm deletion' }));
  expect(await screen.findByText('Transaction deleted.')).toBeInTheDocument();
  expect(JSON.parse(requests(`/agent/platform/approvals/${conversation}`)[0][1].body).approved).toBe(true);
});

it('rejects a proposed deletion without sending approval', async () => {
  withMessages(view('Review this deletion.', [deletion]));
  const base = route;
  route = (path, body) => path.includes('/approvals/') ? response(view('Deletion rejected. No transaction was changed.')) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('Delete the dinner');
  fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
  expect(await screen.findByText('Deletion rejected. No transaction was changed.')).toBeInTheDocument();
  expect(requests(`/agent/platform/approvals/${conversation}`)).toHaveLength(1);
  expect(JSON.parse(requests(`/agent/platform/approvals/${conversation}`)[0][1].body).approved).toBe(false);
});

it('restores a pending approval after reopening without creating another conversation', async () => {
  sessionStorage.setItem(storageKey, conversation);
  const base = route;
  route = (path, body) => path.includes('/conversations/') ? response(view('Review your saved proposal.', [deletion])) : base(path, body);
  render(<Chat onBack={() => {}} />);
  expect(await screen.findByRole('heading', { name: 'Delete this transaction?' })).toBeInTheDocument();
  expect(await screen.findByText('Swiggy dinner')).toBeInTheDocument();
  expect(requests('/agent/platform/conversations')).toHaveLength(0);
  expect(screen.getByRole('textbox')).toBeDisabled();
});

it('replaces an inaccessible stored conversation without showing another account data', async () => {
  sessionStorage.setItem(storageKey, 'old-owner-conversation');
  const base = route;
  route = (path, body) => path.includes('/old-owner-conversation/') ? response({ error: 'conversation not found' }, 404) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
  expect(requests('/agent/platform/conversations')).toHaveLength(1);
  expect(sessionStorage.getItem(storageKey)).toBe(conversation);
});

it('retries an uncertain approval with the exact same request ID and decision', async () => {
  withMessages(view('Review this transaction.', [create]));
  const base = route;
  let approvals = 0;
  route = (path, body) => {
    if (path.includes('/approvals/')) {
      approvals++;
      return approvals === 1 ? Promise.reject(new Error('Network connection lost')) : response(view('Transaction saved.'));
    }
    return base(path, body);
  };
  render(<Chat onBack={() => {}} />);
  await send();
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm & save' }));
  const retry = await screen.findByRole('button', { name: 'Retry request' });
  expect(screen.getByRole('button', { name: 'Confirm & save' })).toBeDisabled();
  expect(screen.queryByText('Transaction saved.')).not.toBeInTheDocument();
  fireEvent.click(retry);
  expect(await screen.findByText('Transaction saved.')).toBeInTheDocument();
  const calls = requests(`/agent/platform/approvals/${conversation}`);
  expect(calls).toHaveLength(2);
  expect(calls[0][1].body).toBe(calls[1][1].body);
});

it('recovers current conversation after a stale approval instead of trapping the user in retries', async () => {
  withMessages(view('Review this transaction.', [create]));
  const base = route;
  route = (path, body) => {
    if (path.includes('/approvals/')) return response({ error: 'approval is no longer pending' }, 409);
    if (path.includes('/conversations/')) return response(view('This transaction was already saved.'));
    return base(path, body);
  };
  render(<Chat onBack={() => {}} />);
  await send();
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm & save' }));
  expect(await screen.findByText('This transaction was already saved.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry request' })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox')).toBeEnabled();
});

it('blocks a changed or unavailable target but still allows rejection', async () => {
  withMessages(view('Review this deletion.', [deletion]));
  const base = route;
  route = (path, body) => path === '/agent/transactions/transaction-1' ? response({ ...target, version: 4 }) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('Delete dinner');
  expect(await screen.findByText(/changed after the proposal/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Confirm deletion' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
});

it('reloads the selected record when the provider reuses a tool call ID', async () => {
  withMessages(view('Review this correction.', [update]));
  const base = route;
  route = (path, body) => {
    if (path.includes('/approvals/')) return response(view('Review the next record.', [{ ...deletion, callId: update.callId, args: { id: 'transaction-2', version: 1 } }]));
    if (path === '/agent/transactions/transaction-2') return response({ ...target, id: 'transaction-2', description: 'Taxi ride', amount: 200, version: 1 });
    return base(path, body);
  };
  render(<Chat onBack={() => {}} />);
  await send('Correct dinner then delete taxi');
  await screen.findAllByText('Swiggy dinner');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm changes' }));
  expect(await screen.findByText('Taxi ride')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Confirm deletion' })).toBeEnabled();
});

it('shows transaction dates in India time at the midnight boundary', async () => {
  withMessages(view('Review this deletion.', [deletion]));
  const base = route;
  route = (path, body) => path === '/agent/transactions/transaction-1'
    ? response({ ...target, occurredAt: '2026-12-06T20:00:00Z' }) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('Delete this transaction');
  expect(await screen.findByText('7 Dec 2026, 1:30 am IST')).toBeInTheDocument();
});

it('preserves the legacy expense draft and confirmation flow when platform is disabled', async () => {
  route = (path) => {
    if (path === '/agent/status') return response({ provider: 'local', configured: true });
    if (path === '/agent/chat') return response({ text: 'Please check the details.', draft: { id: 'draft', amount: 420, description: 'Swiggy', category: 'Food' } });
    if (path === '/agent/confirm') return response({ text: 'Expense saved.', saved: true });
    throw new Error(`Unexpected request ${path}`);
  };
  render(<Chat onBack={() => {}} />);
  await send();
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm & save' }));
  expect(await screen.findByText('Expense saved.')).toBeInTheDocument();
  expect(screen.getByText('SAVED')).toBeInTheDocument();
  expect(requests('/agent/platform/conversations')).toHaveLength(0);
});

it('adds a chat expense to Review without a confirm step', async () => {
  route = (path) => {
    if (path === '/agent/status') return response({ provider: 'local', configured: true, mode: 'ai' });
    if (path === '/agent/chat') return response({ text: 'Added to your Review Inbox.', draft: { id: 'tx-1', amount: 420, description: 'Uber to office', category: 'Travel' }, saved: true, inReview: true });
    throw new Error(`Unexpected request ${path}`);
  };
  render(<Chat onBack={() => {}} />);
  await send('paid 420 for uber to office');
  expect(await screen.findByText('Added to your Review Inbox.')).toBeInTheDocument();
  expect(screen.getByText('IN REVIEW')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm & save' })).not.toBeInTheDocument();
  expect(requests('/agent/confirm')).toHaveLength(0);
});

it('shows a friendly message instead of server details when the local assistant is unavailable, and retries', async () => {
  let attempts = 0;
  route = (path) => {
    if (path === '/agent/status') return response({ provider: 'local', configured: true, mode: 'ai' });
    attempts++;
    return attempts === 1 ? response({ error: 'Set OPENAI_API_KEY on the server.' }, 503) : response({ text: 'You spent ₹800 this month.' });
  };
  render(<Chat onBack={() => {}} />);
  await send('How much this month?');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent("The assistant isn't connected yet — you can still add transactions from the form.");
  expect(alert).not.toHaveTextContent('OPENAI_API_KEY');
  expect(screen.queryByText('SAVED')).not.toBeInTheDocument();
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('You spent ₹800 this month.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('falls back to basic mode with a clear notice when the shared assistant is not connected', async () => {
  const onBack = vi.fn();
  route = (path) => {
    if (path === '/agent/status') return response({ provider: 'platform', configured: true, available: false });
    if (path === '/agent/chat') return response({ text: 'Please check the details.', draft: { id: 'draft', amount: 420, description: 'Swiggy for dinner', category: 'Food' } });
    throw new Error(`Unexpected request ${path}`);
  };
  const onOpenForm = vi.fn();
  render(<Chat onBack={onBack} onOpenForm={onOpenForm} />);
  expect(await screen.findByText("The assistant isn't connected yet — you can still add transactions from the form.")).toBeInTheDocument();
  expect(screen.getByText(/^Here's what I can do without AI/)).toBeInTheDocument();
  await send('₹420 at Swiggy for dinner');
  expect(await screen.findByText('Swiggy for dinner')).toBeInTheDocument();
  expect(requests('/agent/platform/conversations')).toHaveLength(0);
  fireEvent.click(screen.getByRole('button', { name: 'Open the form' }));
  expect(onOpenForm).toHaveBeenCalled();
  expect(onBack).not.toHaveBeenCalled();
});

it('opens in basic mode instead of an error when the status check fails on the server', async () => {
  route = (path) => path === '/agent/status' ? response({ error: 'boom' }, 500) : response({ text: 'ok' });
  render(<Chat onBack={() => {}} />);
  await waitFor(() => expect(screen.getByRole('textbox')).toBeEnabled());
  expect(screen.getByText("The assistant isn't connected yet — you can still add transactions from the form.")).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('switches to basic mode when the shared assistant reports its model is unavailable', async () => {
  withMessages({ error: 'The assistant is not connected to an AI model yet.', code: 'assistant_unavailable' });
  const base = route;
  route = (path, body) => path === '/agent/platform/messages' ? response({ error: 'The assistant is not connected to an AI model yet.', code: 'assistant_unavailable' }, 503)
    : path === '/agent/chat' ? response({ text: 'From 2026-11-01 through 2026-11-30 (UTC), you spent ₹800.00 across 2 expenses.' }) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('How much did I spend last month?');
  expect(await screen.findByText(/Meanwhile I can record simple expenses/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry request' })).not.toBeInTheDocument();
  await send('How much did I spend last month?');
  expect(await screen.findByText(/you spent ₹800.00/)).toBeInTheDocument();
  expect(requests('/agent/platform/messages')).toHaveLength(1);
});

it('sends with Enter, keeps Shift+Enter for a new line, and offers example prompts', async () => {
  withMessages(view('Done.'));
  render(<Chat onBack={() => {}} />);
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message the expense assistant' })).toBeEnabled());
  const box = screen.getByRole('textbox', { name: 'Message the expense assistant' });
  expect(within(screen.getByRole('region', { name: 'Example requests' })).getByRole('button', { name: /Fix an amount/ })).toBeEnabled();
  fireEvent.change(box, { target: { value: 'Line one' } });
  fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
  expect(requests('/agent/platform/messages')).toHaveLength(0);
  fireEvent.keyDown(box, { key: 'Enter' });
  expect(await screen.findByText('Done.')).toBeInTheDocument();
  expect(JSON.parse(requests('/agent/platform/messages')[0][1].body).text).toBe('Line one');
});

it('shows category before and after when recategorizing, with a non-destructive confirm', async () => {
  const recategorize = { interruptId: 'interrupt-cat', callId: 'call-cat', tool: 'update_transaction', args: { id: 'transaction-1', version: 3, categoryId: 'travel' } };
  withMessages(view('Move it to Travel?', [recategorize]));
  const base = route;
  route = (path, body) => path === '/bootstrap' ? response({ categories: [...bootstrap.categories, { id: 'travel', name: 'Travel' }], accounts: [] })
    : path === '/agent/transactions/transaction-1' ? response({ ...target, categoryId: 'food' }) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('Put the Swiggy dinner under travel');
  const card = await screen.findByRole('region', { name: 'Review transaction change' });
  const row = within(card).getByText('Category').parentElement!;
  expect(await within(row).findByText('Travel')).toHaveClass('after-value');
  expect(await within(row).findByText('Food')).toHaveClass('before-value');
  expect(within(card).getByRole('button', { name: 'Confirm changes' })).not.toHaveClass('danger');
});

it('styles deletion confirmation as destructive and disables both buttons while the decision is sent', async () => {
  withMessages(view('Review this deletion.', [deletion]));
  const base = route;
  let finish: (value: Response) => void = () => {};
  route = (path, body) => path.includes('/approvals/') ? new Promise<Response>(resolve => { finish = resolve; }) : base(path, body);
  render(<Chat onBack={() => {}} />);
  await send('Delete the dinner');
  const card = await screen.findByRole('region', { name: 'Review transaction change' });
  await within(card).findByText('Swiggy dinner');
  const confirm = within(card).getByRole('button', { name: 'Confirm deletion' });
  expect(confirm).toHaveClass('danger');
  fireEvent.click(confirm);
  await waitFor(() => expect(confirm).toBeDisabled());
  expect(within(card).getByRole('button', { name: 'Cancel' })).toBeDisabled();
  expect(screen.getByLabelText('Assistant is typing')).toBeInTheDocument();
  finish(new Response(JSON.stringify(view('Transaction deleted.')), { status: 200, headers: { 'content-type': 'application/json' } }));
  expect(await screen.findByText('Transaction deleted.')).toBeInTheDocument();
});
