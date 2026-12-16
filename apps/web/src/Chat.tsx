import { FormEvent, KeyboardEvent, useEffect, useRef, useState } from 'react';
import './chat.css';
import { apiUrl, dateTimeLabel as dateLabel, money } from './lib';

const CONVERSATION_KEY = 'expensepilot.agent.conversation';
type Draft = { id: string; amount: number; description: string; category: string };
type Message = { id: string; role: 'assistant' | 'user'; text: string; draft?: Draft; confirmed?: boolean; inReview?: boolean };
type Pending = { interruptId: string; callId: string; tool: string; args: Record<string, unknown> };
type View = { messages: { id?: string; role: 'user' | 'assistant'; content: string }[]; pending: Pending[] };
type Operation = { path: string; body: Record<string, unknown> };
type Context = { categories?: { id: string; name: string; subcategories?: { id: string; name: string }[] }[]; accounts?: { id: string; name: string }[] };
type Named = { id?: string; name: string } | null;
type Target = {
  id: string; description: string; amount: number; occurredAt?: string; version?: number; type?: string; note?: string | null;
  categoryId?: string | null; subcategoryId?: string | null; accountId?: string | null; category?: Named; subcategory?: Named; account?: Named;
};
export const NOT_CONNECTED = 'The assistant isn\'t connected yet — you can still add transactions from the form.';
const welcome: Message = { id: 'welcome', role: 'assistant', text: 'Add a transaction, find something you recorded, or ask about your spending. I will ask you to confirm before saving, changing, or deleting a transaction.' };
const basicWelcome: Message = { id: 'welcome', role: 'assistant', text: 'Here\'s what I can do without AI: record a simple expense (like “₹420 at Swiggy for dinner”) and tell you how much you spent in a month. Expenses you add here wait in Review until you approve them.' };
const PROMPTS = {
  basic: [['🍜', '₹420 at Swiggy', '₹420 at Swiggy for dinner'], ['📊', 'Last month', 'How much did I spend last month?']],
  platform: [
    ['🍜', '₹420 at Swiggy', '₹420 at Swiggy for dinner'], ['📊', 'Last month', 'How much did I spend last month?'],
    ['🔎', 'Find transactions', 'Find my recent transactions'], ['🏷️', 'Categorize', 'Put my latest Uber ride under Transport'],
    ['✏️', 'Fix an amount', 'Change my last Swiggy order to ₹450'], ['🗑️', 'Delete one', 'Delete my most recent coffee expense'],
  ],
} as const;

class RequestError extends Error {
  constructor(message: string, public status = 0, public code = '') { super(message); }
}
async function request(path: string, body?: object) {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
  } catch { throw new RequestError('We couldn\'t reach ExpensePilot. Check your connection and try again.'); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new RequestError(friendly(response.status, data.error), response.status, typeof data.code === 'string' ? data.code : '');
  return data;
}
// Server and configuration details never reach the person using the chat.
function friendly(status: number, message?: string) {
  if (status === 502 || status === 503 || status === 504) return NOT_CONNECTED;
  if (status >= 500) return 'Something went wrong on our side. Please try again.';
  if (status === 401) return 'Your session has ended. Sign in again to keep chatting.';
  return message || `The request could not be completed (${status}).`;
}
function storedConversation() { try { return sessionStorage.getItem(CONVERSATION_KEY); } catch { return null; } }
function rememberConversation(id: string | null) { try { id ? sessionStorage.setItem(CONVERSATION_KEY, id) : sessionStorage.removeItem(CONVERSATION_KEY); } catch { /* Chat still works without browser storage. */ } }

export default function Chat({ onBack, onOpenForm }: { onBack: () => void; onOpenForm?: () => void }) {
  const [messages, setMessages] = useState<Message[]>([welcome]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(true);
  const [provider, setProvider] = useState<'platform' | 'local' | null>(null);
  const [basic, setBasic] = useState(false);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [retry, setRetry] = useState<Operation | null>(null);
  const [localRetry, setLocalRetry] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [initializeKey, setInitializeKey] = useState(0);
  const [context, setContext] = useState<Context>({});
  const [target, setTarget] = useState<Target | null>(null);
  const [targetError, setTargetError] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const reviewRef = useRef<HTMLHeadingElement>(null);
  const locked = useRef(false);
  const action = pending[0];
  const canSend = !busy && !retry && !pending.length && !!provider && (provider === 'local' || !!conversationId);
  useEffect(() => { endRef.current?.scrollIntoView?.({ behavior: 'smooth' }); }, [messages, busy, pending, error]);
  // Move focus to whatever needs the person next: the approval card, or the composer once it is usable.
  useEffect(() => { if (action) reviewRef.current?.focus(); }, [action]);
  useEffect(() => { if (canSend && !error) inputRef.current?.focus(); }, [canSend, error]);
  const applyView = (view: View) => {
    setMessages(view.messages.length ? view.messages.map((message, i) => ({ id: message.id || `message-${i}`, role: message.role, text: message.content })) : [welcome]);
    setPending(view.pending || []);
  };
  const add = (message: Omit<Message, 'id'>) => setMessages(items => [...items, { ...message, id: crypto.randomUUID() }]);
  const switchToBasic = () => { setProvider('local'); setBasic(true); setConversationId(null); setPending([]); };

  useEffect(() => {
    let active = true;
    setBusy(true); setError('');
    async function initialize() {
      try {
        const status = await request('/agent/status');
        if (!active) return;
        // The shared assistant is optional: without it, simple expenses and totals still work here.
        if (status.provider !== 'platform' || status.configured === false || status.available === false) {
          setProvider('local'); setBasic(status.provider === 'platform' || status.mode === 'basic');
          setMessages([basicWelcome]);
          return;
        }
        setProvider('platform'); setBasic(false);
        const id = storedConversation();
        if (id) {
          try {
            const view = await request(`/agent/platform/conversations/${encodeURIComponent(id)}/messages`);
            if (active) { setConversationId(id); applyView(view); }
            return;
          } catch (cause) {
            if (!(cause instanceof RequestError) || cause.status !== 404) throw cause;
            rememberConversation(null);
          }
        }
        const conversation = await request('/agent/platform/conversations', { agent: 'expensepilot' });
        if (active) { setConversationId(conversation.id); rememberConversation(conversation.id); }
      } catch (cause) {
        if (!active) return;
        if (cause instanceof RequestError && cause.status >= 500) { switchToBasic(); setMessages([basicWelcome]); return; }
        setProvider(null);
        setError(cause instanceof Error ? cause.message : 'Unable to open your conversation.');
      } finally { if (active) setBusy(false); }
    }
    void initialize();
    return () => { active = false; };
  }, [initializeKey]);

  useEffect(() => {
    let active = true;
    setTarget(null); setTargetError('');
    if (!action) return;
    request('/bootstrap').then(value => { if (active) setContext(value); }).catch(() => {});
    if (typeof action.args.id === 'string') {
      request(`/agent/transactions/${encodeURIComponent(action.args.id)}`).then(value => { if (active) setTarget(value); })
        .catch(cause => { if (active) setTargetError(cause instanceof Error ? cause.message : 'Unable to load this transaction.'); });
    }
    return () => { active = false; };
  }, [action]);

  async function execute(operation: Operation) {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError('');
    try {
      const view = await request(operation.path, operation.body);
      applyView(view); setRetry(null);
    } catch (cause) {
      // The shared assistant lost its model: nothing ran, so switch to basic mode instead of offering a retry.
      if (cause instanceof RequestError && cause.code === 'assistant_unavailable' && operation.path === '/agent/platform/messages') {
        switchToBasic(); setRetry(null);
        add({ role: 'assistant', text: `${NOT_CONNECTED} Meanwhile I can record simple expenses and totals here — send your message again.` });
        return;
      }
      // Reuse the exact request ID after uncertain delivery so a completed write cannot run twice.
      setRetry(operation);
      if (cause instanceof RequestError && [400, 403, 404, 409].includes(cause.status) && conversationId) {
        try {
          applyView(await request(`/agent/platform/conversations/${encodeURIComponent(conversationId)}/messages`));
          setRetry(null);
        } catch { /* Keep the original request available until conversation state can be recovered. */ }
      }
      setError(cause instanceof Error ? cause.message : 'The request could not be completed.');
    } finally { locked.current = false; setBusy(false); }
  }
  async function sendLocal(message: string) {
    locked.current = true; setBusy(true); setError(''); setLocalRetry(null);
    try {
      const result = await request('/agent/chat', { message });
      add({ role: 'assistant', text: result.text, draft: result.draft, confirmed: Boolean(result.draft && result.saved), inReview: Boolean(result.inReview) });
    } catch (cause) {
      setLocalRetry(message);
      setError(cause instanceof Error ? cause.message : 'Unable to process your request.');
    } finally { locked.current = false; setBusy(false); }
  }
  async function send(event?: FormEvent, suggested?: string) {
    event?.preventDefault();
    const message = (suggested ?? input).trim();
    if (!message || !canSend || locked.current) return;
    setInput(''); add({ role: 'user', text: message });
    if (provider === 'platform') {
      await execute({ path: '/agent/platform/messages', body: { requestId: crypto.randomUUID(), conversationId, text: message } });
      return;
    }
    await sendLocal(message);
  }
  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends; Shift+Enter (or an IME composition) keeps typing.
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
  }
  async function confirmLegacy(message: Message) {
    if (!message.draft || busy || locked.current) return;
    locked.current = true; setBusy(true); setError('');
    try {
      const result = await request('/agent/confirm', { draftId: message.draft.id });
      setMessages(items => items.map(item => item.id === message.id ? { ...item, confirmed: true } : item));
      add({ role: 'assistant', text: result.text });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to save the expense.'); }
    finally { locked.current = false; setBusy(false); }
  }
  async function decide(approved: boolean) {
    if (!action || !conversationId || busy || retry) return;
    await execute({ path: `/agent/platform/approvals/${encodeURIComponent(conversationId)}`, body: { requestId: crypto.randomUUID(), interruptId: action.interruptId, callId: action.callId, approved } });
  }
  const isDelete = action?.tool === 'delete_transaction';
  const isUpdate = action?.tool === 'update_transaction';
  const needsTarget = isDelete || isUpdate;
  const targetChanged = target && typeof action?.args.version === 'number' && target.version !== action.args.version;
  const knownAction = !!action?.interruptId && ['create_transaction', 'update_transaction', 'delete_transaction'].includes(action.tool);
  const prompts = provider === 'platform' ? PROMPTS.platform : PROMPTS.basic;
  const empty = messages.every(message => message.id === 'welcome');

  return <div className="chat-scope"><main className="chat-app">
    <header className="chat-header"><button className="chat-back" type="button" onClick={onBack} aria-label="Back to dashboard">←</button><div className="logo-mark">₹</div><div><div className="brand">Expense<span>Pilot</span></div><p>Your expense assistant</p></div>{provider && <span className={`status${provider === 'platform' ? ' online' : ''}`}><i aria-hidden="true" />{provider === 'platform' ? 'Assistant online' : basic ? 'Basic mode' : 'Assistant'}</span>}</header>
    <section className="chat-hero"><div><span className="eyebrow">Your AI assistant ✨</span><h1>Your money,<br />in a conversation.</h1><p>{provider === 'platform' ? 'Find transactions, record spending, and review changes before they happen. Your requests and relevant financial details are sent to the configured AI provider.' : basic ? 'Record a simple expense or ask about your spending. Confirm the details before saving. Basic mode runs inside ExpensePilot.' : 'Record an expense or ask about your spending. Confirm the details before saving. Your requests and relevant financial details are sent to the configured AI provider.'}</p></div><div className="hero-sticker">💬<span>💸</span></div></section>
    {basic && <div className="chat-notice" role="status"><p><strong>{NOT_CONNECTED}</strong> Here I can still record simple expenses and answer spending totals. Finding, editing and deleting transactions will be available once it's connected.</p><button type="button" onClick={onOpenForm ?? onBack}>Open the form</button></div>}
    <section className="chat-window" aria-label="Expense conversation" aria-busy={busy} aria-live="polite">
      {messages.map(message => <article className={`message ${message.role}`} key={message.id}>{message.role === 'assistant' && <div className="bot-avatar" aria-hidden="true">₹</div>}<div className="message-body"><span className="sr-only">{message.role === 'assistant' ? 'Assistant: ' : 'You: '}</span><p>{message.text}</p>{message.draft && <div className="transaction-card"><div><small>{message.inReview ? 'IN REVIEW' : message.confirmed ? 'SAVED' : 'NOT SAVED'}</small><strong>{message.draft.description}</strong><span className="category-tag">{message.draft.category}</span></div><b>{money(message.draft.amount)}</b>{!message.confirmed && <button type="button" disabled={busy} onClick={() => void confirmLegacy(message)}>Confirm &amp; save</button>}</div>}</div></article>)}
      {action && <section className={`action-review${isDelete ? ' deletion-review' : ''}`} aria-label="Review transaction change" aria-describedby="review-summary">
        <span className="eyebrow">{isDelete ? '⚠️ Permanent change' : 'Confirmation required'}</span><h2 ref={reviewRef} tabIndex={-1}>{isDelete ? 'Delete this transaction?' : isUpdate ? 'Update this transaction?' : 'Save this transaction?'}</h2>
        {needsTarget && <div className="target-transaction">{target ? <><strong>{target.description}</strong><b>{money(target.amount)}</b>{target.occurredAt && <span>{dateLabel(target.occurredAt)}</span>}{target.category?.name && <span className="category-tag">{target.category.name}</span>}</> : <p role={targetError ? 'alert' : undefined}>{targetError || 'Loading the transaction to review…'}</p>}</div>}
        {isDelete ? <p id="review-summary">This permanently removes the transaction above and updates your totals. This can't be undone from chat.</p> : <><p id="review-summary" className="sr-only">{isUpdate ? 'Changes from the current value to the proposed value.' : 'Details of the new transaction.'}</p><ActionDetails args={action.args} context={context} before={isUpdate ? target : null} /></>}
        {targetChanged && <p role="status">This transaction changed after the proposal. Cancel and ask for the change again.</p>}
        {!knownAction && <p>This action cannot be approved here. Cancel it and describe the transaction change again.</p>}
        <div className="approval-buttons"><button type="button" className={isDelete ? 'danger' : 'primary'} aria-busy={busy} disabled={busy || !!retry || !knownAction || !!targetChanged || (needsTarget && (!target || target.id !== action.args.id))} onClick={() => void decide(true)}>{isDelete ? 'Confirm deletion' : isUpdate ? 'Confirm changes' : 'Confirm & save'}</button><button type="button" disabled={busy || !!retry} onClick={() => void decide(false)}>Cancel</button></div>
      </section>}
      {error && <div className="chat-error" role="alert"><p>{error}</p>{retry ? <><p>The result has not been confirmed here. Retry this request to recover its result safely.</p><button type="button" disabled={busy} onClick={() => void execute(retry)}>Retry request</button></> : localRetry ? <button type="button" disabled={busy} onClick={() => void sendLocal(localRetry)}>Try again</button> : !provider && <button type="button" disabled={busy} onClick={() => setInitializeKey(value => value + 1)}>Retry opening chat</button>}</div>}
      {busy && <article className="message assistant" aria-label="Assistant is typing"><div className="bot-avatar" aria-hidden="true">₹</div><div className="typing" role="status"><span className="sr-only">Assistant is typing…</span><i /><i /><i /></div></article>}<div ref={endRef} />
    </section>
    {!pending.length && <section className="quick-prompts" aria-label="Example requests"><span>{empty ? 'Try one of these' : 'More ideas'}</span><div>{prompts.map(([icon, label, text]) => <button type="button" key={text} title={text} disabled={!canSend} onClick={() => void send(undefined, text)}><span aria-hidden="true">{icon}</span> {label}</button>)}</div></section>}
    {pending.length > 0 && <p className="review-hint">Confirm or cancel the proposed change before sending another message.</p>}
    <form className="composer" onSubmit={send}><textarea ref={inputRef} rows={1} value={input} onChange={event => setInput(event.target.value)} onKeyDown={onComposerKey} disabled={!canSend} maxLength={provider === 'platform' ? 4000 : 1000} placeholder={provider === 'platform' ? 'Add, find, change, or delete a transaction' : 'Describe an expense or ask about spending'} aria-label="Message the expense assistant" aria-describedby="composer-hint" /><span id="composer-hint" className="sr-only">Press Enter to send, Shift+Enter for a new line.</span><button type="submit" disabled={!input.trim() || !canSend} aria-label="Send message">↑</button></form>
  </main></div>;
}

const LABELS: Record<string, string> = { amount: 'Amount', description: 'Description', type: 'Type', occurredAt: 'Date', categoryId: 'Category', subcategoryId: 'Subcategory', accountId: 'Account', note: 'Note' };
function ActionDetails({ args, context, before }: { args: Record<string, unknown>; context: Context; before: Target | null }) {
  const show = (key: string, value: unknown, fallbackName?: string | null) => {
    if (value === null || value === undefined || value === '') return 'None';
    if (key === 'amount' && typeof value === 'number') return money(value);
    if (key === 'occurredAt' && typeof value === 'string') return dateLabel(value);
    if (key === 'categoryId') return context.categories?.find(item => item.id === value)?.name || fallbackName || String(value);
    if (key === 'subcategoryId') return context.categories?.flatMap(item => item.subcategories || []).find(item => item.id === value)?.name || fallbackName || String(value);
    if (key === 'accountId') return context.accounts?.find(item => item.id === value)?.name || fallbackName || String(value);
    if (key === 'type') return String(value).charAt(0) + String(value).slice(1).toLowerCase();
    return String(value);
  };
  const previous = (key: string) => {
    if (!before) return undefined;
    const names: Record<string, string | null | undefined> = { categoryId: before.category?.name, subcategoryId: before.subcategory?.name, accountId: before.account?.name };
    return show(key, (before as Record<string, unknown>)[key], names[key]);
  };
  // The business API clears an existing subcategory when changing its parent category.
  const clearsSubcategory = !!before?.subcategoryId && 'categoryId' in args && args.categoryId !== before.categoryId && !('subcategoryId' in args);
  return <dl className="action-details">{Object.entries(LABELS).filter(([key]) => key in args || (key === 'subcategoryId' && clearsSubcategory)).map(([key, label]) => {
    const after = show(key, key === 'subcategoryId' && clearsSubcategory ? null : args[key]);
    const was = previous(key);
    return <div key={key}><dt>{label}</dt><dd>{was !== undefined && was !== after ? <><span className="sr-only">was </span><span className="before-value">{was}</span><span className="arrow" aria-hidden="true"> → </span><span className="sr-only">, will be </span><span className="after-value">{after}</span></> : after}</dd></div>;
  })}</dl>;
}
