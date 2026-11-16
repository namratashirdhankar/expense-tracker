import { FormEvent, useEffect, useRef, useState } from 'react';
import './chat.css';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';

type Category = { id: string; name: string; icon?: string; subcategories: { id: string; name: string }[] };
type Bootstrap = { user: { name: string }; categories: Category[] };
type ParsedTransaction = { id: string; amount: number; description: string; category: { name: string; icon?: string }; subcategory?: { name: string } | null; occurredAt?: string };
type Message = { id: string; role: 'assistant' | 'user'; text: string; transaction?: ParsedTransaction };

const demoBootstrap: Bootstrap = {
  user: { name: 'Namrata' },
  categories: [
    { id: 'food', name: 'Food', icon: '🍜', subcategories: [{ id: 'dining', name: 'Dining' }, { id: 'delivery', name: 'Delivery' }] },
    { id: 'shopping', name: 'Shopping', icon: '🛍️', subcategories: [{ id: 'online', name: 'Online' }] },
    { id: 'travel', name: 'Travel', icon: '✈️', subcategories: [{ id: 'cab', name: 'Cab' }] },
    { id: 'bills', name: 'Bills', icon: '💡', subcategories: [] },
  ],
};

const money = (value: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(value);

function localParse(message: string, categories: Category[]): ParsedTransaction {
  const amount = Number(message.match(/(?:₹|rs\.?|inr\s*)\s*([\d,]+(?:\.\d{1,2})?)/i)?.[1]?.replace(/,/g, '') ?? message.match(/\b(\d+(?:\.\d{1,2})?)\b/)?.[1] ?? 0);
  const text = message.toLowerCase();
  const categoryName = text.match(/swiggy|zomato|restaurant|cafe|coffee|lunch|dinner|food|grocery|blinkit|zepto/) ? 'Food'
    : text.match(/uber|ola|metro|flight|train|cab|fuel/) ? 'Travel'
    : text.match(/amazon|myntra|shopping|clothes|store/) ? 'Shopping'
    : text.match(/rent|electricity|internet|recharge|bill|netflix/) ? 'Bills' : 'Other';
  const category = categories.find((item) => item.name.toLowerCase() === categoryName.toLowerCase()) ?? { id: 'other', name: 'Other', icon: '✨', subcategories: [] };
  const subcategory = category.subcategories.find((item) => text.includes(item.name.toLowerCase())) ?? category.subcategories[0];
  return { id: `local-${Date.now()}`, amount, description: message.replace(/(?:₹|rs\.?|inr)\s*[\d,.]+/i, '').trim() || 'Transaction', category, subcategory };
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(API + path);
  if (!response.ok) throw new Error('Request failed');
  return response.json();
}

function Chat({ onBack }: { onBack: () => void }) {
  const [boot, setBoot] = useState<Bootstrap>(demoBootstrap);
  const [messages, setMessages] = useState<Message[]>([
    { id: 'welcome', role: 'assistant', text: 'Hi! Send an expense naturally — I’ll save it and tag it for you. Try “₹420 at Swiggy” or “Paid 1,200 for Uber”.' },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [connected, setConnected] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getJson<Bootstrap>('/bootstrap').then((data) => { setBoot(data); setConnected(true); }).catch(() => setConnected(false));
  }, []);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const send = async (event?: FormEvent, suggested?: string) => {
    event?.preventDefault();
    const text = (suggested ?? input).trim();
    if (!text || sending) return;
    setInput('');
    setMessages((items) => [...items, { id: `user-${Date.now()}`, role: 'user', text }]);
    setSending(true);
    try {
      const response = await fetch(API + '/chat/transactions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text }) });
      if (!response.ok) throw new Error('Could not save');
      const transaction: ParsedTransaction = await response.json();
      setMessages((items) => [...items, { id: `saved-${Date.now()}`, role: 'assistant', text: 'Done — I added this to your expenses.', transaction }]);
      setConnected(true);
    } catch {
      const transaction = localParse(text, boot.categories);
      setMessages((items) => [...items, { id: `saved-${Date.now()}`, role: 'assistant', text: 'Tagged for you. Connect the API to save it to your tracker.', transaction }]);
    } finally { setSending(false); }
  };

  return <div className="chat-scope"><main className="chat-app">
    <header className="chat-header">
      <button className="chat-back" type="button" onClick={onBack} aria-label="Back to dashboard">←</button><div className="logo-mark">₹</div>
      <div><div className="brand">Expense<span>Buddy</span></div><p>Your chat-first expense tracker</p></div>
      <div className={`status ${connected ? 'online' : ''}`}><i />{connected ? 'Synced' : 'Demo'}</div>
    </header>

    <section className="chat-hero">
      <div><span className="eyebrow">Hello, {boot.user.name} ✨</span><h1>Tell me what<br />you spent.</h1><p>No forms. Just chat naturally and your expense is neatly categorised.</p></div>
      <div className="hero-sticker">💬<span>💸</span></div>
    </section>

    <section className="chat-window" aria-label="Expense conversation">
      <div className="chat-label"><span />Today<span /></div>
      {messages.map((message) => <article className={`message ${message.role}`} key={message.id}>
        {message.role === 'assistant' && <div className="bot-avatar">₹</div>}
        <div className="message-body"><p>{message.text}</p>{message.transaction && <TransactionCard transaction={message.transaction} />}</div>
      </article>)}
      {sending && <article className="message assistant"><div className="bot-avatar">₹</div><div className="typing"><i /><i /><i /></div></article>}
      <div ref={endRef} />
    </section>

    <section className="quick-prompts"><span>Try one of these</span><div><button onClick={() => send(undefined, '₹420 at Swiggy for dinner')}>🍜 ₹420 at Swiggy</button><button onClick={() => send(undefined, 'Paid ₹280 for Uber')}>🚕 ₹280 for Uber</button><button onClick={() => send(undefined, 'Amazon shopping ₹1,999')}>🛍️ Amazon ₹1,999</button></div></section>

    <form className="composer" onSubmit={send}><input value={input} onChange={(event) => setInput(event.target.value)} placeholder="e.g. ₹350 for coffee with a friend" aria-label="Describe an expense" /><button type="submit" disabled={!input.trim() || sending} aria-label="Send expense">↑</button></form>
  </main></div>;
}

function TransactionCard({ transaction }: { transaction: ParsedTransaction }) {
  return <div className="transaction-card"><div className="transaction-icon">{transaction.category.icon || '✨'}</div><div><small>EXPENSE ADDED</small><strong>{transaction.description}</strong><span className="category-tag">{transaction.category.name}{transaction.subcategory ? ` · ${transaction.subcategory.name}` : ''}</span></div><b>{money(Number(transaction.amount))}</b></div>;
}

export default Chat;
