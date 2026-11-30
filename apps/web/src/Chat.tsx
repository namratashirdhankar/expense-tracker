import { FormEvent, useEffect, useRef, useState } from 'react';
import './chat.css';

const API = import.meta.env.VITE_API_URL ?? '';
type Draft = { id: string; amount: number; description: string; category: string };
type Message = { id: string; role: 'assistant' | 'user'; text: string; draft?: Draft; confirmed?: boolean };

async function post(path: string, body: object) {
  const response = await fetch(`${API.replace(/\/$/, '')}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

export default function Chat({ onBack }: { onBack: () => void }) {
  const [messages, setMessages] = useState<Message[]>([{ id: 'welcome', role: 'assistant', text: 'Tell me about an expense or ask how much you spent last month. I will ask you to confirm before saving.' }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView?.({ behavior: 'smooth' }); }, [messages, busy]);
  const add = (message: Omit<Message, 'id'>) => setMessages(items => [...items, { ...message, id: crypto.randomUUID() }]);

  async function send(event?: FormEvent, suggested?: string) {
    event?.preventDefault();
    const message = (suggested ?? input).trim();
    if (!message || busy) return;
    setInput(''); add({ role: 'user', text: message }); setBusy(true);
    try {
      const result = await post('/agent/chat', { message });
      add({ role: 'assistant', text: result.text, draft: result.draft });
    } catch (error) { add({ role: 'assistant', text: error instanceof Error ? error.message : 'Unable to process your request.' }); }
    finally { setBusy(false); }
  }
  async function confirm(message: Message) {
    if (!message.draft || busy) return;
    setBusy(true);
    try {
      const result = await post('/agent/confirm', { draftId: message.draft.id });
      setMessages(items => items.map(item => item.id === message.id ? { ...item, confirmed: true } : item));
      add({ role: 'assistant', text: result.text });
    } catch (error) { add({ role: 'assistant', text: error instanceof Error ? error.message : 'Unable to save the expense.' }); }
    finally { setBusy(false); }
  }
  return <div className="chat-scope"><main className="chat-app">
    <header className="chat-header"><button className="chat-back" type="button" onClick={onBack} aria-label="Back to dashboard">←</button><div className="logo-mark">₹</div><div><div className="brand">Expense<span>Buddy</span></div><p>Your expense assistant</p></div></header>
    <section className="chat-hero"><div><span className="eyebrow">Your AI assistant ✨</span><h1>Tell me what<br />you spent.</h1><p>Your messages are sent to the configured AI provider. Please avoid sharing sensitive information.</p></div><div className="hero-sticker">💬<span>💸</span></div></section>
    <section className="chat-window" aria-label="Expense conversation">
      {messages.map(message => <article className={`message ${message.role}`} key={message.id}>{message.role === 'assistant' && <div className="bot-avatar">₹</div>}<div className="message-body"><p>{message.text}</p>{message.draft && <div className="transaction-card"><div><small>{message.confirmed ? 'SAVED' : 'NOT SAVED'}</small><strong>{message.draft.description}</strong><span className="category-tag">{message.draft.category}</span></div><b>{new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(message.draft.amount)}</b>{!message.confirmed && <button type="button" disabled={busy} onClick={() => void confirm(message)}>Confirm &amp; save</button>}</div>}</div></article>)}
      {busy && <article className="message assistant"><div className="bot-avatar">₹</div><div className="typing"><i /><i /><i /></div></article>}<div ref={endRef} />
    </section>
    <section className="quick-prompts"><span>Try one of these</span><div><button type="button" disabled={busy} onClick={() => void send(undefined, '₹420 at Swiggy for dinner')}>🍜 ₹420 at Swiggy</button><button type="button" disabled={busy} onClick={() => void send(undefined, 'How much did I spend last month?')}>📊 Last month</button></div></section>
    <form className="composer" onSubmit={send}><input value={input} onChange={event => setInput(event.target.value)} maxLength={1000} placeholder="Describe an expense or ask about spending" aria-label="Message the expense assistant" /><button type="submit" disabled={!input.trim() || busy} aria-label="Send message">↑</button></form>
  </main></div>;
}
