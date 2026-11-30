import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Chat from './Chat';

const API = import.meta.env.VITE_API_URL ?? '.';
const apiUrl = (path:string) => API === '.' ? `.${path}` : `${API.replace(/\/$/, '')}${path}`;

type Category = { id:string; name:string; icon?:string; kind?:string; monthlyLimit?:number|null; subcategories:{id:string;name:string;monthlyLimit?:number|null}[] };
type Friend = { id:string; name:string; email?:string|null; phone?:string|null; balance?:number; owed?:number; owes?:number };
type Account = { id:string; name:string; maskedId?:string; provider?:string };
type Bootstrap = {
  user:{name:string;email?:string;picture?:string|null};
  categories:Category[];
  friends:Friend[];
  accounts:Account[];
  gmail?:{lastSyncAt?:string|null;gmailConnectedAt?:string|null}|null;
};
type TagSpend = { name:string; count:number; spent:number };
type TagUsage = { name:string; count:number };
type Dashboard = { income:number; expenses:number; investments:number; saved:number; receivable:number; payable:number; pending:number; budget:number; budgetUsedPercent:number; topTags?:TagSpend[] };
type Split = {id:string;label:string;amount:number;isUser:boolean;friendId?:string|null;friend?:{name:string}};
type Transaction = {
  id:string;
  amount:number;
  currency?:string;
  type:string;
  reviewStatus:string;
  description:string;
  merchant?:string;
  merchantRaw?:string|null;
  occurredAt:string;
  note?:string|null;
  categorySource?:'rule'|'user'|null;
  category?:{id?:string;name:string;icon?:string}|null;
  subcategory?:{id?:string;name:string}|null;
  account?:{id?:string;name:string;maskedId?:string}|null;
  transferAccount?:{id?:string;name:string;maskedId?:string}|null;
  paidByFriendId?:string|null;
  payer?:{id:string;name:string}|null;
  splits?:Split[];
  tags?:string[];
};
type ReviewItem = Transaction & { importedMessage?:{confidence?:string;sender?:string;subject?:string} };
type LearnedRule = { id:string; merchantKey:string; merchantName:string; others:{count:number;pending:number;approved:number} };
type RulePrompt = LearnedRule & { categoryId:string; subcategoryId:string|null };
type RuleApplied = { applicationId:string; updated:number; merchantName:string };
type RuleMatch = { ruleId:string; merchantName:string; category:{id:string;name:string;icon?:string|null}; subcategory:{id:string;name:string}|null };
const UNDO_TOAST_MS = 10_000;
type MerchantRule = { id:string; merchantKey:string; merchantName:string; category:{id:string;name:string;icon?:string}; subcategory?:{id:string;name:string}|null; updatedAt?:string };
type AppTab = 'home'|'transactions'|'review'|'add'|'friends'|'categories'|'chat';
type SyncResult = { imported?:number; duplicates?:number; alreadyImported?:number; unparsed?:number; ignoredNonBank?:number; checked?:number; candidateMessages?:number; error?:string };

const emptyDashboard: Dashboard = { income:0, expenses:0, investments:0, saved:0, receivable:0, payable:0, pending:0, budget:80000, budgetUsedPercent:0 };
const money = (value:number) => new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR', maximumFractionDigits:0 }).format(Number(value) || 0);
const dateLabel = (value:string) => new Intl.DateTimeFormat('en-IN', { day:'numeric', month:'short', year:'numeric' }).format(new Date(value));

// Same rules as normalizeTag in apps/worker/src/tags.ts (the Worker normalizes again on save).
const MAX_TAGS = 10;
export function normalizeTag(value:string){return value.trim().toLowerCase().replace(/^#+/,'').replace(/\s+/g,'-').replace(/[^\p{L}\p{N}_-]/gu,'').replace(/-{2,}/g,'-').replace(/^-+|-+$/g,'').slice(0,32).replace(/-+$/,'');}

async function requestJson<T>(path:string, init?:RequestInit):Promise<T> {
  const response = await fetch(apiUrl(path), { cache:'no-store', ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as any)?.error || `Request failed (${response.status})`);
  return body as T;
}

function applyApprovedTransaction(dashboard:Dashboard, tx:Transaction, direction:1|-1, adjustPending=false):Dashboard {
  const next = {...dashboard};
  if (adjustPending) next.pending = Math.max(0, next.pending - direction);
  const amount = Number(tx.amount) || 0;
  if (tx.type === 'INCOME') next.income += direction * amount;
  if (tx.type === 'INVESTMENT') next.investments += direction * amount;
  if (tx.type === 'EXPENSE') next.expenses += direction * amount;
  if (tx.type === 'FRIEND_EXPENSE') {
    const mySplit = tx.splits?.find(split => split.isUser);
    const myAmount = mySplit ? Number(mySplit.amount) : amount;
    next.expenses += direction * myAmount;
    if (tx.paidByFriendId) next.payable += direction * myAmount;
    else next.receivable += direction * (tx.splits || []).filter(split => !split.isUser).reduce((sum, split) => sum + Number(split.amount), 0);
  }
  next.saved = next.income - next.expenses - next.investments;
  next.budgetUsedPercent = next.budget > 0 ? Math.min(100, Math.round((next.expenses / next.budget) * 100)) : 0;
  return next;
}

function App() {
  const [tab,setTab] = useState<AppTab>('home');
  const [boot,setBoot] = useState<Bootstrap|null>(null);
  const [dashboard,setDashboard] = useState<Dashboard>(emptyDashboard);
  const [review,setReview] = useState<ReviewItem[]>([]);
  const [transactions,setTransactions] = useState<Transaction[]>([]);
  const [loading,setLoading] = useState(true);
  const [error,setError] = useState('');
  const [status,setStatus] = useState('');
  const [syncing,setSyncing] = useState(false);
  const [approving,setApproving] = useState<Set<string>>(new Set());
  const [tagging,setTagging] = useState<Set<string>>(new Set());
  const [savingLimit,setSavingLimit] = useState(false);
  const [rulePrompt,setRulePrompt] = useState<RulePrompt|null>(null);
  const [applyingRule,setApplyingRule] = useState(false);
  const [undoToast,setUndoToast] = useState<RuleApplied|null>(null);
  const [undoing,setUndoing] = useState(false);
  const [tagUsage,setTagUsage] = useState<TagUsage[]>([]);
  const [tagFilter,setTagFilter] = useState('');
  const tagSaves = useRef<Map<string,Promise<void>>>(new Map());
  const autoSyncStarted = useRef(false);
  const tagQueues = useRef<Map<string,Promise<void>>>(new Map());
  const tagVersions = useRef<Record<string,number>>({});

  const loadAll = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      const [b,d,r,t,g] = await Promise.all([
        requestJson<Bootstrap>('/bootstrap'),
        requestJson<Dashboard>('/dashboard'),
        requestJson<ReviewItem[]>('/review'),
        requestJson<Transaction[]>('/transactions'),
        requestJson<TagUsage[]>('/tags').catch(() => []),
      ]);
      setBoot(b); setDashboard(d); setReview(r); setTransactions(t); setTagUsage(Array.isArray(g) ? g : []); setError('');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load your data.');
      return false;
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAll(true); }, [loadAll]);

  const syncEmail = useCallback(async (automatic = false) => {
    if (syncing) return;
    setSyncing(true);
    if (!automatic) setStatus('Syncing bank transactions…');
    try {
      const result = await requestJson<SyncResult>('/gmail/sync', { method:'POST' });
      const imported = Number(result.imported || 0);
      const duplicates = Number(result.duplicates || result.alreadyImported || 0);
      const ignored = Number(result.ignoredNonBank || 0);
      setStatus(imported > 0
        ? `${imported} new transaction${imported === 1 ? '' : 's'} added to Review.${duplicates ? ` ${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped.` : ''}`
        : `Sync complete. No new bank transactions.${ignored ? ` ${ignored} non-bank email${ignored === 1 ? '' : 's'} ignored.` : ''}`);
      await loadAll(false);
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : 'Unable to sync Gmail.');
    } finally {
      setSyncing(false);
    }
  }, [loadAll, syncing]);

  useEffect(() => {
    if (!boot || autoSyncStarted.current || boot.gmail?.lastSyncAt || !boot.gmail?.gmailConnectedAt) return;
    autoSyncStarted.current = true;
    void syncEmail(true);
  }, [boot, syncEmail]);

  // After a recategorization the Worker upserts a merchant rule and reports how many other transactions of that
  // merchant have a different category. Offer to apply it to them; "No" keeps the rule for future transactions only.
  const offerRule = (rule:LearnedRule|null|undefined, categoryId:string, subcategoryId:string|null) => {
    if (!rule) return;
    if (rule.others?.count > 0) setRulePrompt({...rule, categoryId, subcategoryId});
    else setRulePrompt(current => current?.id === rule.id ? null : current);
  };

  const applyRuleToOthers = async (prompt:RulePrompt) => {
    setApplyingRule(true);
    try {
      const result = await requestJson<{updated:number;applicationId?:string|null}>('/merchant-rules/' + encodeURIComponent(prompt.id) + '/apply', { method:'POST' });
      setRulePrompt(null);
      // The Worker keeps the previous categories for a few minutes: offer Undo in a short-lived toast.
      if (result.applicationId) { setStatus(''); setUndoToast({ applicationId:result.applicationId, updated:result.updated, merchantName:prompt.merchantName }); }
      else setStatus(`Updated ${result.updated} other ${prompt.merchantName} transaction${result.updated === 1 ? '' : 's'}.`);
      void loadAll(false);
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : 'Could not apply the rule.');
    } finally {
      setApplyingRule(false);
    }
  };

  useEffect(() => {
    if (!undoToast) return;
    const timer = window.setTimeout(() => setUndoToast(current => current === undoToast ? null : current), UNDO_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [undoToast]);

  const undoApply = async (applied:RuleApplied) => {
    setUndoing(true);
    try {
      const result = await requestJson<{restored:number;skipped:number}>('/merchant-rules/applications/' + encodeURIComponent(applied.applicationId) + '/undo', { method:'POST' });
      setUndoToast(null);
      const plural = (n:number) => `${n} transaction${n === 1 ? '' : 's'}`;
      setStatus(`Undone. Restored ${plural(result.restored)}.${result.skipped ? ` ${plural(result.skipped)} changed since then ${result.skipped === 1 ? 'was' : 'were'} left as ${result.skipped === 1 ? 'it is' : 'they are'}.` : ''}`);
      void loadAll(false);
    } catch (cause) {
      setUndoToast(null);
      setStatus(cause instanceof Error ? cause.message : 'Could not undo.');
    } finally {
      setUndoing(false);
    }
  };

  const tagReview = (id:string, categoryId:string, subcategoryId = '') => {
    if (!boot || !categoryId) return;
    const category = boot.categories.find(item => item.id === categoryId);
    if (!category) return;
    const subcategory = subcategoryId ? category.subcategories.find(item => item.id === subcategoryId) : undefined;
    const nextCategory = { id:category.id, name:category.name, icon:category.icon };
    const nextSubcategory = subcategory ? { id:subcategory.id, name:subcategory.name } : null;

    setReview(current => current.map(item => item.id === id ? {...item, category:nextCategory, subcategory:nextSubcategory, categorySource:'user'} : item));
    setTransactions(current => current.map(item => item.id === id ? {...item, category:nextCategory, subcategory:nextSubcategory, categorySource:'user'} : item));
    setTagging(current => new Set(current).add(id));

    const version = (tagVersions.current[id] || 0) + 1;
    tagVersions.current[id] = version;
    const previous = tagQueues.current.get(id) || Promise.resolve();
    const task = previous.catch(() => undefined).then(async () => {
      const result = await requestJson<{ok:boolean;rule?:LearnedRule|null}>('/review/' + encodeURIComponent(id) + '/category', {
        method:'PATCH', headers:{'content-type':'application/json'},
        body:JSON.stringify({ categoryId, subcategoryId:subcategoryId || null }),
      });
      if (tagVersions.current[id] === version) offerRule(result?.rule, categoryId, subcategoryId || null);
    });
    tagQueues.current.set(id, task);

    void task.catch(cause => {
      if (tagVersions.current[id] !== version) return;
      setStatus(cause instanceof Error ? cause.message : 'Could not save category.');
      void loadAll(false);
    }).finally(() => {
      if (tagVersions.current[id] === version) setTagging(current => { const next = new Set(current); next.delete(id); return next; });
      if (tagQueues.current.get(id) === task) tagQueues.current.delete(id);
    });
  };

  // Free-form tags on an existing transaction (Review cards). Saved immediately and in order per transaction.
  const saveTags = (id:string, tags:string[]) => {
    setReview(current => current.map(item => item.id === id ? {...item, tags} : item));
    setTransactions(current => current.map(item => item.id === id ? {...item, tags} : item));
    const previous = tagSaves.current.get(id) || Promise.resolve();
    const task = previous.catch(() => undefined).then(async () => {
      await requestJson('/transactions/' + encodeURIComponent(id) + '/tags', {
        method:'PUT', headers:{'content-type':'application/json'}, body:JSON.stringify({ tags }),
      });
    });
    tagSaves.current.set(id, task);
    void task.then(async () => {
      if (tagSaves.current.get(id) !== task) return;
      const usage = await requestJson<TagUsage[]>('/tags').catch(() => null);
      if (Array.isArray(usage)) setTagUsage(usage);
    }, cause => {
      setStatus(cause instanceof Error ? cause.message : 'Could not save tags.');
      void loadAll(false);
    }).finally(() => { if (tagSaves.current.get(id) === task) tagSaves.current.delete(id); });
  };

  const approve = async (id:string, categoryId?:string, subcategoryId?:string) => {
    if (approving.has(id)) return;
    const item = review.find(tx => tx.id === id);
    if (!item) return;
    const finalCategoryId = categoryId || item.category?.id || '';
    const finalSubcategoryId = subcategoryId ?? item.subcategory?.id ?? '';
    const selectedCategory = finalCategoryId ? boot?.categories.find(category => category.id === finalCategoryId) : undefined;
    const selectedSubcategory = selectedCategory && finalSubcategoryId ? selectedCategory.subcategories.find(subcategory => subcategory.id === finalSubcategoryId) : undefined;
    const approvedItem:ReviewItem = {...item,
      category:selectedCategory ? { id:selectedCategory.id, name:selectedCategory.name, icon:selectedCategory.icon } : item.category,
      subcategory:selectedSubcategory ? { id:selectedSubcategory.id, name:selectedSubcategory.name } : (finalSubcategoryId ? item.subcategory : null),
    };

    setApproving(current => new Set(current).add(id));
    setStatus('');
    setReview(current => current.filter(tx => tx.id !== id));
    setTransactions(current => current.map(tx => tx.id === id ? {...tx, reviewStatus:'APPROVED', category:approvedItem.category, subcategory:approvedItem.subcategory} : tx));
    setDashboard(current => applyApprovedTransaction(current, approvedItem, 1, true));

    try {
      const result = await requestJson<{ok:boolean;rule?:LearnedRule|null}>('/review/' + encodeURIComponent(id) + '/approve', {
        method:'PATCH', headers:{'content-type':'application/json'},
        body:JSON.stringify({ categoryId:finalCategoryId || null, subcategoryId:finalSubcategoryId || null }),
      });
      setStatus('Transaction approved and category saved.');
      if (finalCategoryId) offerRule(result?.rule, finalCategoryId, finalSubcategoryId || null);
      void loadAll(false);
    } catch (cause) {
      setReview(current => current.some(tx => tx.id === item.id) ? current : [item, ...current]);
      setTransactions(current => current.map(tx => tx.id === id ? {...tx, reviewStatus:'PENDING', category:item.category, subcategory:item.subcategory} : tx));
      setDashboard(current => applyApprovedTransaction(current, approvedItem, -1, true));
      setStatus(cause instanceof Error ? cause.message : 'Could not approve transaction.');
    } finally {
      setApproving(current => { const next = new Set(current); next.delete(id); return next; });
    }
  };

  const saveLimit = async (limit:number) => {
    if (!Number.isFinite(limit) || limit <= 0) throw new Error('Enter a valid monthly spending limit.');
    const previous = dashboard;
    setDashboard({...dashboard,budget:limit,budgetUsedPercent:Math.min(100,Math.round((dashboard.expenses/limit)*100))});
    setSavingLimit(true); setStatus('');
    try {
      const result = await requestJson<{monthlySpendingLimit:number}>('/settings/monthly-spending-limit', {
        method:'PATCH', headers:{'content-type':'application/json'}, body:JSON.stringify({ monthlySpendingLimit:limit }),
      });
      const persisted = Number(result.monthlySpendingLimit);
      setDashboard(current => ({...current,budget:persisted,budgetUsedPercent:persisted>0?Math.min(100,Math.round((current.expenses/persisted)*100)):0}));
      setStatus('Monthly spending limit saved.');
    } catch (cause) { setDashboard(previous); throw cause; }
    finally { setSavingLimit(false); }
  };

  const transactionCreated = (transaction:Transaction) => {
    setTransactions(current => [transaction, ...current.filter(item => item.id !== transaction.id)]);
    setDashboard(current => applyApprovedTransaction(current, transaction, 1));
    setTab('transactions'); setStatus('Transaction saved.'); void loadAll(false);
  };

  const categoryCreated = (category:Category) => {
    setBoot(current => current ? ({...current,categories:[...current.categories.filter(item => item.id !== category.id),category].sort((a,b)=>a.name.localeCompare(b.name))}) : current);
    setStatus('Category created.');
  };

  if (loading && !boot) return <LoadingShell />;
  if (!boot) return <div className="app-shell"><main className="screen"><section className="empty app-error">⚠️<h3>Could not load ExpensePilot</h3><p>{error || 'Please try again.'}</p><button className="primary-wide" onClick={()=>void loadAll(true)}>Try again</button></section></main></div>;
  if (tab === 'chat') return <Chat onBack={() => { setTab('home'); void loadAll(false); }} />;

  const initial = boot.user.name?.trim()?.[0]?.toUpperCase() || 'U';
  const tagNames = tagUsage.map(tag => tag.name);
  const showTag = (name:string) => { setTagFilter(name); setTab('transactions'); };
  return <div className="app-shell">
    <div className="blob blob-a" /><div className="blob blob-b" /><div className="blob blob-c" />
    <header className="brandbar"><div className="brand-copy"><div className="brand">Expense<span>Pilot</span></div><div className="tagline">Small spends. Brighter tomorrows.</div></div><div className="header-actions"><button className="assistant-button" type="button" onClick={()=>setTab('chat')} aria-label="Open AI assistant" title="AI assistant">💬<span>Ask AI</span></button><button className="sync-button" type="button" onClick={()=>void syncEmail(false)} disabled={syncing} aria-label="Sync bank transactions from Gmail">{syncing?'↻ Syncing…':'↻ Sync'}</button><div className="avatar" title={boot.user.name}>{initial}</div></div></header>
    {(status || error) && <div className={'app-status '+(error?'error':'')} role="status"><span>{error || status}</span><button type="button" aria-label="Dismiss message" onClick={()=>{setStatus('');setError('')}}>×</button></div>}
    {rulePrompt && <RuleApplyPrompt prompt={rulePrompt} categories={boot.categories} applying={applyingRule} onYes={()=>void applyRuleToOthers(rulePrompt)} onNo={()=>{setRulePrompt(null);setStatus(`Rule saved. New ${rulePrompt.merchantName} transactions will be pre-filled.`);}}/>}
    {undoToast && <UndoToast applied={undoToast} undoing={undoing} onUndo={()=>void undoApply(undoToast)}/>}
    <main className="screen">
      {tab==='home'&&<Home boot={boot} dashboard={dashboard} onReview={()=>setTab('review')} onAdd={()=>setTab('add')} onTransactions={()=>setTab('transactions')}  onSaveLimit={saveLimit} savingLimit={savingLimit} onShowTag={showTag}/>} 
      {tab==='transactions'&&<Transactions items={transactions} tagNames={tagNames} tagFilter={tagFilter} onTagFilter={setTagFilter}/>} 
      {tab==='review'&&<Review items={review} categories={boot.categories} pending={dashboard.pending} approving={approving} tagging={tagging} onTag={tagReview} onApprove={approve} tagNames={tagNames} onTagsChange={saveTags}/>} 
      {tab==='add'&&<AddTransaction boot={boot} tagNames={tagNames} onSaved={transactionCreated}/>} 
      {tab==='friends'&&<Friends friends={boot.friends} receivable={dashboard.receivable} payable={dashboard.payable} onChanged={()=>void loadAll(false)}/>} 
      {tab==='categories'&&<Categories categories={boot.categories} onCreated={categoryCreated}/>} 
    </main>
    <nav className="bottom-nav six-nav" aria-label="Main navigation">
      <Nav active={tab==='home'} icon="⌂" label="Home" onClick={()=>setTab('home')}/><Nav active={tab==='transactions'} icon="↕" label="Transactions" onClick={()=>setTab('transactions')}/><Nav active={tab==='review'} icon="▤" label="Review" badge={review.length||dashboard.pending} onClick={()=>setTab('review')}/><button className="fab" aria-label="Add transaction" onClick={()=>setTab('add')}>＋</button><Nav active={tab==='friends'} icon="♟" label="Friends" onClick={()=>setTab('friends')}/><Nav active={tab==='categories'} icon="◫" label="Categories" onClick={()=>setTab('categories')}/>
    </nav>
  </div>;
}

function categoryLabel(categories:Category[], categoryId:string, subcategoryId?:string|null){
  const category=categories.find(item=>item.id===categoryId); if(!category)return 'this category';
  const subcategory=subcategoryId?category.subcategories.find(item=>item.id===subcategoryId):undefined;
  return subcategory?`${category.name} › ${subcategory.name}`:category.name;
}

function RuleApplyPrompt({prompt,categories,applying,onYes,onNo}:{prompt:RulePrompt;categories:Category[];applying:boolean;onYes:()=>void;onNo:()=>void}){
  const {count,pending,approved}=prompt.others;
  const parts=[pending?`${pending} pending`:'',approved?`${approved} already approved`:''].filter(Boolean).join(', ');
  return <section className="rule-prompt" role="dialog" aria-label="Apply merchant rule" aria-live="polite">
    <div><b>Apply to {count} other {prompt.merchantName} transaction{count===1?'':'s'}?</b><small>Set {count===1?'it':'them'} to {categoryLabel(categories,prompt.categoryId,prompt.subcategoryId)}{parts?` (${parts})`:''}. New {prompt.merchantName} transactions will be pre-filled either way, and still wait in Review for your approval.</small></div>
    <div className="rule-prompt-actions"><button type="button" className="rule-yes" onClick={onYes} disabled={applying}>{applying?'Applying…':'Yes, apply'}</button><button type="button" onClick={onNo} disabled={applying}>No</button></div>
  </section>;
}

function LoadingShell(){ return <div className="app-shell"><header className="brandbar"><div className="brand">Expense<span>Pilot</span></div></header><main className="screen"><div className="loading-card"><span className="spinner"/>Loading your money…</div></main></div>; }
function Nav({active,icon,label,badge,onClick}:{active:boolean;icon:string;label:string;badge?:number;onClick:()=>void}){ return <button className={'nav-item '+(active?'active':'')} aria-label={label} onClick={onClick}><span className="nav-icon">{icon}{badge?<b>{badge}</b>:null}</span><small>{label}</small></button>; }

function Home({boot,dashboard,onReview,onAdd,onTransactions,onSaveLimit,savingLimit,onShowTag}:{boot:Bootstrap;dashboard:Dashboard;onReview:()=>void;onAdd:()=>void;onTransactions:()=>void;onSaveLimit:(limit:number)=>Promise<void>;savingLimit:boolean;onShowTag:(name:string)=>void}){
  const [editingLimit,setEditingLimit]=useState(false); const [limitValue,setLimitValue]=useState(String(dashboard.budget||'')); const [limitError,setLimitError]=useState('');
  useEffect(()=>{if(!editingLimit)setLimitValue(String(dashboard.budget||''));},[dashboard.budget,editingLimit]);
  const submitLimit=async(event:FormEvent)=>{event.preventDefault();setLimitError('');try{await onSaveLimit(Number(limitValue));setEditingLimit(false);}catch(cause){setLimitError(cause instanceof Error?cause.message:'Could not save limit.');}};
  return <div className="stack"><section className="hero"><div className="eyebrow">Hello, {boot.user.name} ✨</div><h1>Make your money<br/><em>feel lighter.</em></h1><p>One calm place for spending, saving and shared expenses.</p><div className="hero-art">🌿<span>☕</span>🌼</div></section>
    <section className="month-card"><div className="section-head"><strong>This month</strong><button className="link-button" onClick={onTransactions}>All transactions →</button></div><div className="metric-grid"><Metric label="Income" value={money(dashboard.income)} tone="mint"/><Metric label="Spent" value={money(dashboard.expenses)} tone="pink"/><Metric label="Saved" value={money(dashboard.saved)} tone="yellow"/></div><div className="budget"><div className="budget-title-row"><b>Monthly spending</b><span>{money(dashboard.expenses)} / {money(dashboard.budget)}</span></div><div className="track"><i style={{width:dashboard.budgetUsedPercent+'%'}}/></div><div className="budget-note">🎯 <b>{Math.max(0,100-dashboard.budgetUsedPercent)}% left</b> before your limit</div>{!editingLimit?<div className="budget-limit-row"><div><small>Monthly spending limit</small><b>{money(dashboard.budget)}</b></div><button type="button" className="budget-edit" onClick={()=>setEditingLimit(true)}>Edit limit</button></div>:<form className="budget-limit-form" onSubmit={submitLimit}><label><small>Monthly spending limit</small><div className="limit-input"><span>₹</span><input aria-label="Monthly spending limit" inputMode="decimal" value={limitValue} onChange={e=>setLimitValue(e.target.value)} autoFocus/></div></label><div className="limit-actions"><button type="submit" disabled={savingLimit}>{savingLimit?'Saving…':'Save'}</button><button type="button" onClick={()=>{setEditingLimit(false);setLimitError('');setLimitValue(String(dashboard.budget));}}>Cancel</button></div>{limitError&&<small className="inline-error" role="alert">{limitError}</small>}</form>}</div></section>
    <div className="section-title"><h2>Your categories</h2></div><section className="category-row">{boot.categories.filter(c=>c.kind!=='income').slice(0,4).map((c,i)=><div className={'cat-card c'+i} key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><b>{c.name}</b><small>{c.subcategories.length} subcategories</small></div>)}{boot.categories.filter(c=>c.kind!=='income').length===0&&<div className="mini-empty">No expense categories yet.</div>}</section>
    {!!dashboard.topTags?.length&&<section className="top-tags" aria-label="Top tags"><div className="section-head"><strong>Top tags</strong><small>Approved spending</small></div><ul>{dashboard.topTags.map(tag=><li key={tag.name}><button type="button" className="tag-chip" aria-label={`Show transactions tagged ${tag.name}`} onClick={()=>onShowTag(tag.name)}>#{tag.name}</button><span>{tag.count} txn{tag.count===1?'':'s'}</span><b>{money(tag.spent)}</b></li>)}</ul></section>}
    <div className="section-title"><h2>Quick actions</h2></div><section className="quick-grid"><button className="quick-card" onClick={onReview}><span className="quick-emoji">💌</span><div><b>Review transactions</b><small>{dashboard.pending} waiting for review</small></div><i>→</i></button><button className="quick-card green" onClick={onAdd}><span className="quick-emoji">＋</span><div><b>Add transaction</b><small>Expense, income or investment</small></div><i>→</i></button></section>
    <section className="friend-summary"><div><small>You are owed</small><b className="positive">{money(dashboard.receivable)}</b></div><span>↔</span><div><small>You owe</small><b className="negative">{money(dashboard.payable)}</b></div></section>
  </div>;
}
function Metric({label,value,tone}:{label:string;value:string;tone:string}){return <div className={'metric '+tone}><small>{label}</small><b>{value}</b></div>;}

function Transactions({items,tagNames,tagFilter,onTagFilter}:{items:Transaction[];tagNames:string[];tagFilter:string;onTagFilter:(name:string)=>void}){
  const [filter,setFilter]=useState<'ALL'|'EXPENSE'|'INCOME'|'INVESTMENT'|'TRANSFER'>('ALL'); const [query,setQuery]=useState(''); const [sort,setSort]=useState('date-desc'); const [page,setPage]=useState(1); const pageSize=10;
  const filtered=useMemo(()=>items.filter(item=>{const matchesType=filter==='ALL'||item.type===filter||(filter==='EXPENSE'&&item.type==='FRIEND_EXPENSE');const haystack=[item.description,item.merchant,item.category?.name,item.subcategory?.name,item.account?.name,item.transferAccount?.name,item.payer?.name].filter(Boolean).join(' ').toLowerCase();const matchesTag=!tagFilter||Boolean(item.tags?.includes(tagFilter));return matchesType&&matchesTag&&haystack.includes(query.trim().toLowerCase());}).sort((a,b)=>{if(sort==='date-asc')return +new Date(a.occurredAt)-+new Date(b.occurredAt);if(sort==='amount-desc')return Number(b.amount)-Number(a.amount);if(sort==='amount-asc')return Number(a.amount)-Number(b.amount);if(sort==='name-asc')return (a.merchant||a.description).localeCompare(b.merchant||b.description);return +new Date(b.occurredAt)-+new Date(a.occurredAt);}),[items,filter,query,sort,tagFilter]);
  useEffect(()=>setPage(1),[filter,query,sort,tagFilter]);
  const tagOptions=[...new Set([...tagNames,...items.flatMap(item=>item.tags||[]),...(tagFilter?[tagFilter]:[])])].sort();
  const exportHref=apiUrl('/transactions/export.csv'+(tagFilter?'?tag='+encodeURIComponent(tagFilter):''));
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize)); const safePage=Math.min(page,pages); const visible=filtered.slice((safePage-1)*pageSize,safePage*pageSize);
  return <div className="stack"><section className="page-intro transactions-intro"><div><div className="eyebrow">Everything in one place</div><h1>Transactions</h1><p>{items.length} total record{items.length===1?'':'s'} across income, expenses, investments and transfers.</p></div><span className="mini-illustration">🧾✨</span></section>
    <div className="transaction-toolbar"><div className="transaction-search"><span>⌕</span><input aria-label="Search transactions" placeholder="Search merchant, category or account" value={query} onChange={e=>setQuery(e.target.value)}/></div><select aria-label="Sort transactions" className="transaction-sort" value={sort} onChange={e=>setSort(e.target.value)}><option value="date-desc">Newest first</option><option value="date-asc">Oldest first</option><option value="amount-desc">Amount: high to low</option><option value="amount-asc">Amount: low to high</option><option value="name-asc">Name: A to Z</option></select><a className="export-button" href={exportHref}>⇩ Export CSV</a>{tagOptions.length>0&&<label className="transaction-tag-filter"><span>#</span><select aria-label="Filter by tag" value={tagFilter} onChange={e=>onTagFilter(e.target.value)}><option value="">All tags</option>{tagOptions.map(name=><option key={name} value={name}>#{name}</option>)}</select>{tagFilter&&<button type="button" aria-label="Clear tag filter" onClick={()=>onTagFilter('')}>×</button>}</label>}</div>
    <div className="filter-pills transaction-filters" role="tablist" aria-label="Transaction filters">{(['ALL','EXPENSE','INCOME','INVESTMENT','TRANSFER'] as const).map(value=><button key={value} role="tab" aria-selected={filter===value} className={filter===value?'selected':''} onClick={()=>setFilter(value)}>{value==='ALL'?'All':titleCase(value)}</button>)}</div>
    <section className="transaction-list">{visible.length===0&&<div className="empty">🪴<h3>No transactions found</h3><p>{items.length?'Try another filter or search.':'Sync Gmail or add your first transaction.'}</p></div>}{visible.map(item=><article className="transaction-card" key={item.id}><div className={'transaction-icon '+transactionTone(item.type)}>{transactionEmoji(item.type,item.category?.icon)}</div><div className="transaction-main"><div className="row transaction-title-row"><b>{item.merchant||item.description}</b><strong className={item.type==='INCOME'?'amount-in':item.type==='TRANSFER'?'amount-transfer':'amount-out'}>{item.type==='INCOME'?'+':item.type==='TRANSFER'?'↔ ':'-'}{money(Number(item.amount))}</strong></div><div className="transaction-meta"><span>{dateLabel(item.occurredAt)}</span><span>•</span><span>{item.category?.name||titleCase(item.type)}</span>{item.subcategory?.name&&<><span>•</span><span>{item.subcategory.name}</span></>}</div><div className="transaction-bottom"><small>{item.type==='TRANSFER'?`${item.account?.name||'From account'} → ${item.transferAccount?.name||'To account'}`:(item.payer?`Paid by ${item.payer.name}`:`${item.account?.name||'No account'}${item.account?.maskedId?' '+item.account.maskedId:''}`)}</small><span className={'status-chip '+item.reviewStatus.toLowerCase()}>{titleCase(item.reviewStatus)}</span></div>{!!item.splits?.length&&<div className="split-summary">👯 {item.payer?`${item.payer.name} paid · `:'You paid · '}split with {item.splits.filter(s=>!s.isUser).length} friend{item.splits.filter(s=>!s.isUser).length===1?'':'s'}</div>}{!!item.tags?.length&&<div className="transaction-tags">{item.tags.map(name=><button type="button" key={name} className={'tag-chip'+(tagFilter===name?' selected':'')} aria-pressed={tagFilter===name} aria-label={`Filter by tag ${name}`} onClick={()=>onTagFilter(tagFilter===name?'':name)}>#{name}</button>)}</div>}</div></article>)}</section>
    {filtered.length>pageSize&&<div className="pagination" aria-label="Transaction pagination"><button disabled={safePage<=1} onClick={()=>setPage(p=>Math.max(1,p-1))}>← Previous</button><span>Page {safePage} of {pages}</span><button disabled={safePage>=pages} onClick={()=>setPage(p=>Math.min(pages,p+1))}>Next →</button></div>}
  </div>;
}

function Review({items,categories,pending,onApprove,onTag,approving,tagging,tagNames,onTagsChange}:{items:ReviewItem[];categories:Category[];pending:number;onApprove:(id:string,categoryId?:string,subcategoryId?:string)=>Promise<void>;onTag:(id:string,categoryId:string,subcategoryId?:string)=>void;approving:Set<string>;tagging:Set<string>;tagNames:string[];onTagsChange:(id:string,tags:string[])=>void}){
  const [filter,setFilter]=useState<'all'|'attention'>('all'); const needsAttention=items.filter(item=>(item.importedMessage?.confidence||'medium')!=='high'); const visibleItems=filter==='all'?items:needsAttention;
  return <div className="stack"><section className="page-intro review-intro"><div className="review-intro-copy"><div className="eyebrow">Review · tag · approve</div><h1>Review Inbox <sup>{pending}</sup></h1><p>Choose the category for each amount, then approve it. Category changes save automatically.</p></div><span className="mini-illustration">💌🏷️</span></section><div className="filter-pills" role="tablist" aria-label="Review filters"><button role="tab" aria-selected={filter==='all'} className={filter==='all'?'selected':''} onClick={()=>setFilter('all')}>All <b>{items.length}</b></button><button role="tab" aria-selected={filter==='attention'} className={filter==='attention'?'selected':''} onClick={()=>setFilter('attention')}>Needs attention <b>{needsAttention.length}</b></button></div><section className="review-list">{visibleItems.length===0&&<div className="empty">🎉<h3>You're all caught up</h3><p>No transactions need review in this view.</p></div>}{visibleItems.map(item=>{const categoryOptions=categories.filter(category=>item.type==='INCOME'?category.kind==='income'||category.name==='Salary':category.kind!=='income');const selectedCategory=categoryOptions.find(category=>category.id===item.category?.id);const canApprove=categoryOptions.length===0||Boolean(selectedCategory);const isSavingTag=tagging.has(item.id);return <article className="review-card review-card-v2" key={item.id}><div className="review-card-head"><div className="review-merchant-block"><div className="merchant-logo">{merchantEmoji(item.merchant)}</div><div className="review-merchant-copy"><b title={item.merchantRaw||undefined}>{item.merchant||item.description}</b><small>{dateLabel(item.occurredAt)} · {item.account?.name||'Bank email'}</small></div></div><strong className="review-amount">{money(Number(item.amount))}</strong></div><div className="review-context-row"><span className="confidence">✦ {item.importedMessage?.confidence||'medium'} confidence</span>{item.categorySource==='rule'?<span className="rule-chip">✦ From your rule</span>:<span className="review-source">{item.importedMessage?'Imported from Gmail':'Added manually'}</span>}</div><div className="review-tag-panel"><div className="review-tag-heading"><div><b>Tag this amount</b><small>Pick the category this transaction belongs to</small></div><span className={'review-tag-state '+(isSavingTag?'saving':'')}>{isSavingTag?'Saving…':'Auto-save'}</span></div><div className="review-category-chips" aria-label={`Categories for ${item.merchant||item.description}`}>{categoryOptions.map(category=><button type="button" key={category.id} className={'review-category-chip '+(selectedCategory?.id===category.id?'selected':'')} aria-pressed={selectedCategory?.id===category.id} onClick={()=>onTag(item.id,category.id,'')}><span>{category.icon||'✨'}</span>{category.name}</button>)}</div>{selectedCategory?.subcategories.length?<label className="review-subcategory">Subcategory<select aria-label={`Subcategory for ${item.merchant||item.description}`} value={item.subcategory?.id||''} onChange={event=>onTag(item.id,selectedCategory.id,event.target.value)}><option value="">No subcategory</option>{selectedCategory.subcategories.map(subcategory=><option key={subcategory.id} value={subcategory.id}>{subcategory.name}</option>)}</select></label>:null}{!canApprove&&<div className="review-uncategorized-note">Choose a category before approving this amount.</div>}</div><div className="review-free-tags"><small>Tags <i>optional</i></small><TagInput label={`Tags for ${item.merchant||item.description}`} tags={item.tags||[]} suggestions={tagNames} onChange={tags=>onTagsChange(item.id,tags)}/></div><button className="approve approve-wide" aria-label="Approve" disabled={approving.has(item.id)||!canApprove} onClick={()=>void onApprove(item.id,item.category?.id,item.subcategory?.id)}>{approving.has(item.id)?'Approving…':'Approve & save category →'}</button></article>;})}</section></div>;
}

function equalSplit(total:number, friendIds:string[]){const count=friendIds.length+1;if(count<=1)return {me:total,friends:{}};const base=Math.floor((total/count)*100)/100;const friends:Record<string,number>={};for(const id of friendIds)friends[id]=base;const me=Math.round((total-base*friendIds.length)*100)/100;return {me,friends};}

function UndoToast({applied,undoing,onUndo}:{applied:RuleApplied;undoing:boolean;onUndo:()=>void}){
  return <div className="undo-toast" role="status" aria-label="Rule applied">
    <span>Updated {applied.updated} other {applied.merchantName} transaction{applied.updated===1?'':'s'}.</span>
    <span aria-hidden="true">·</span>
    <button type="button" onClick={onUndo} disabled={undoing}>{undoing?'Undoing…':'Undo'}</button>
  </div>;
}

// "Auto (from your rules)" on the Add form: only for spending entries (Expense, split expense, Investment), where the
// user's expense-kind merchant rules apply. Income keeps an explicit income category; transfers have no category.
const AUTO_CATEGORY='__auto__';
const autoAllowedFor=(type:string)=>type==='EXPENSE'||type==='INVESTMENT';
function ruleHint(match:RuleMatch){return `✦ ${match.merchantName} rule → ${match.category.name}${match.subcategory?` / ${match.subcategory.name}`:''}`;}

function AddTransaction({boot,tagNames,onSaved}:{boot:Bootstrap;tagNames:string[];onSaved:(transaction:Transaction)=>void}){
  type TxType='EXPENSE'|'INCOME'|'TRANSFER'|'INVESTMENT';
  const [type,setType]=useState<TxType>('EXPENSE'); const [amount,setAmount]=useState(''); const [description,setDescription]=useState(''); const [categoryId,setCategoryId]=useState(AUTO_CATEGORY); const [subcategoryId,setSubcategoryId]=useState(''); const [accountId,setAccountId]=useState(boot.accounts[0]?.id||''); const [transferAccountId,setTransferAccountId]=useState(boot.accounts[1]?.id||''); const [split,setSplit]=useState(false); const [selectedFriends,setSelectedFriends]=useState<string[]>([]); const [splitMode,setSplitMode]=useState<'equal'|'unequal'>('equal'); const [customAmounts,setCustomAmounts]=useState<Record<string,string>>({me:''}); const [paidBy,setPaidBy]=useState<'me'|string>('me'); const [saving,setSaving]=useState(false); const [error,setError]=useState(''); const [tags,setTags]=useState<string[]>([]);
  const relevantCategories=boot.categories.filter(c=>type==='INCOME'?c.kind==='income'||c.name==='Salary':c.kind!=='income'); const category=boot.categories.find(c=>c.id===categoryId);
  const autoAllowed=autoAllowedFor(type); const auto=autoAllowed&&categoryId===AUTO_CATEGORY;
  useEffect(()=>{if(type==='TRANSFER'){setCategoryId('');setSubcategoryId('');setSplit(false);return;}if(categoryId===AUTO_CATEGORY&&autoAllowed)return;if(!relevantCategories.some(c=>c.id===categoryId))setCategoryId(autoAllowed?AUTO_CATEGORY:relevantCategories[0]?.id||'');},[type,boot.categories,categoryId,relevantCategories,autoAllowed]);
  // Which rule would categorize this entry: asked from the Worker so there is a single merchant normalizer.
  const matchText=description.trim(); const [ruleMatch,setRuleMatch]=useState<{text:string;type:string;match:RuleMatch|null}|null>(null);
  useEffect(()=>{if(!auto||!matchText){setRuleMatch(null);return;}let cancelled=false;const timer=window.setTimeout(()=>{requestJson<{match?:RuleMatch|null}>(`/merchant-rules/match?text=${encodeURIComponent(matchText)}&type=${type}`).then(result=>{if(!cancelled)setRuleMatch({text:matchText,type,match:result?.match||null});}).catch(()=>{if(!cancelled)setRuleMatch(null);});},250);return()=>{cancelled=true;window.clearTimeout(timer);};},[auto,matchText,type]);
  const currentMatch=ruleMatch&&ruleMatch.text===matchText&&ruleMatch.type===type?ruleMatch:null;
  const noRuleMessage='No rule matches this description yet. Pick a category.';
  useEffect(()=>{if(currentMatch?.match||!auto)setError(current=>current===noRuleMessage?'':current);},[currentMatch,auto]);
  useEffect(()=>{setSubcategoryId(category?.subcategories[0]?.id||'');},[categoryId,category]);
  useEffect(()=>{if(type!=='EXPENSE'){setSplit(false);setSelectedFriends([]);setPaidBy('me');}},[type]);
  useEffect(()=>{if(paidBy!=='me'&&!selectedFriends.includes(paidBy))setPaidBy('me');},[selectedFriends,paidBy]);
  const total=Number(amount)||0; const equal=equalSplit(total,selectedFriends); const customTotal=(Number(customAmounts.me)||0)+selectedFriends.reduce((sum,id)=>sum+(Number(customAmounts[id])||0),0);
  const toggleFriend=(id:string)=>setSelectedFriends(current=>current.includes(id)?current.filter(item=>item!==id):[...current,id]);
  const submit=async(e:FormEvent)=>{e.preventDefault();setError('');if(!Number(amount)||Number(amount)<=0){setError('Enter a valid amount.');return;}if(!description.trim()){setError('Add a description.');return;}if(type==='TRANSFER'&&(!accountId||!transferAccountId||accountId===transferAccountId)){setError('Choose two different accounts for the transfer.');return;}if(auto&&currentMatch&&!currentMatch.match){setError(noRuleMessage);return;}const payload:any={amount:Number(amount),description:description.trim(),categoryId:auto?null:categoryId||null,subcategoryId:auto?null:subcategoryId||null,accountId:accountId||null,transferAccountId:type==='TRANSFER'?transferAccountId:null,type,tags};if(auto)payload.autoCategory=true;if(type==='EXPENSE'&&split){if(!selectedFriends.length){setError('Choose at least one friend to split with.');return;}if(splitMode==='unequal'&&Math.abs(customTotal-total)>0.01){setError(`Split amounts must add up to ${money(total)}.`);return;}payload.paidByFriendId=paidBy==='me'?null:paidBy;payload.split=[{label:'Me',amount:splitMode==='equal'?equal.me:Number(customAmounts.me)||0,isUser:true},...selectedFriends.map(id=>{const friend=boot.friends.find(f=>f.id===id)!;return {label:friend.name,amount:splitMode==='equal'?equal.friends[id]:Number(customAmounts[id])||0,friendId:id,isUser:false};})];if(paidBy!=='me')payload.accountId=null;}setSaving(true);try{const transaction=await requestJson<Transaction>('/transactions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});onSaved(transaction);setAmount('');setDescription('');setTags([]);setSelectedFriends([]);setSplit(false);setPaidBy('me');}catch(cause){setError(cause instanceof Error?cause.message:'Could not save this transaction.');}finally{setSaving(false);}};
  const title=type==='EXPENSE'?'Add expense':type==='INCOME'?'Add income':type==='TRANSFER'?'Add transfer':'Add investment';
  return <form className="stack" onSubmit={submit}><section className="page-intro compact"><div><div className="eyebrow">New transaction</div><h1>{title}</h1></div><span className="mini-illustration">🧾🌸</span></section><div className="type-tabs" role="tablist" aria-label="Transaction type">{([['EXPENSE','Expense'],['INCOME','Income'],['TRANSFER','Transfer'],['INVESTMENT','Investment']] as [TxType,string][]).map(([value,label])=><button key={value} role="tab" aria-selected={type===value} type="button" className={type===value?'active':''} onClick={()=>setType(value)}>{label}</button>)}</div>
    <section className="form-card"><label>Amount<div className="money-input"><span>₹</span><input aria-label="Amount" value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal" placeholder="0"/></div></label><label>Description<input aria-label="Description" value={description} onChange={e=>setDescription(e.target.value)} placeholder="e.g. Dinner at Toit"/></label>{auto&&<p className={'auto-hint'+(currentMatch&&!currentMatch.match?' none':'')} aria-live="polite" data-testid="auto-category-hint">{!matchText?'Type the merchant in the description to use your rules.':!currentMatch?'Checking your rules…':currentMatch.match?<><b>{ruleHint(currentMatch.match)}</b><small>Saved to Review for a one-tap approval.</small></>:noRuleMessage}</p>}{type!=='TRANSFER'&&<div className="two-col"><label>Category<select aria-label="Category" value={categoryId} onChange={e=>{setCategoryId(e.target.value);setError('');}} aria-invalid={error===noRuleMessage||undefined}>{autoAllowed&&<option value={AUTO_CATEGORY}>✦ Auto (from your rules)</option>}{relevantCategories.map(c=><option value={c.id} key={c.id}>{c.icon} {c.name}</option>)}</select></label><label>Subcategory<select aria-label="Subcategory" value={auto?'':subcategoryId} onChange={e=>setSubcategoryId(e.target.value)} disabled={auto}>{auto?<option value="">From the rule</option>:<option value="">None</option>}{!auto&&category?.subcategories.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label></div>}{type==='TRANSFER'?<div className="two-col"><label>From account<select aria-label="From account" value={accountId} onChange={e=>setAccountId(e.target.value)}><option value="">Select account</option>{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name}{a.maskedId?' '+a.maskedId:''}</option>)}</select></label><label>To account<select aria-label="To account" value={transferAccountId} onChange={e=>setTransferAccountId(e.target.value)}><option value="">Select account</option>{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name}{a.maskedId?' '+a.maskedId:''}</option>)}</select></label></div>:<label>Payment account<select aria-label="Payment account" value={accountId} onChange={e=>setAccountId(e.target.value)} disabled={split&&paidBy!=='me'}><option value="">No account</option>{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name}{a.maskedId?' '+a.maskedId:''}</option>)}</select></label>}<div className="tag-field"><span>Tags <i>optional</i></span><TagInput label="Tags" tags={tags} suggestions={tagNames} onChange={setTags}/></div>{error&&<div className="form-error" role="alert">{error}</div>}</section>
    {type==='EXPENSE'&&boot.friends.length>0&&<section className="split-card"><div className="section-head"><div><small>Shared expense</small><h2>Split with friends</h2></div><label className="switch"><input aria-label="Split with friends" type="checkbox" checked={split} onChange={e=>setSplit(e.target.checked)}/><i/></label></div>{split&&<><div className="friend-picker"><b>Who is included?</b>{boot.friends.map(friend=><label key={friend.id} className={selectedFriends.includes(friend.id)?'selected':''}><input type="checkbox" aria-label={`Include ${friend.name}`} checked={selectedFriends.includes(friend.id)} onChange={()=>toggleFriend(friend.id)}/><span className="person-avatar">{friend.name[0]}</span><span>{friend.name}</span></label>)}</div>{selectedFriends.length>0&&<><div className="split-methods"><button type="button" className={splitMode==='equal'?'active':''} onClick={()=>setSplitMode('equal')}>Split equally</button><button type="button" className={splitMode==='unequal'?'active':''} onClick={()=>setSplitMode('unequal')}>Split unequally</button></div><label className="payer-select">Who paid?<select aria-label="Who paid" value={paidBy} onChange={e=>setPaidBy(e.target.value)}><option value="me">Me</option>{selectedFriends.map(id=>{const friend=boot.friends.find(f=>f.id===id)!;return <option key={id} value={id}>{friend.name}</option>;})}</select></label>{splitMode==='equal'?<div className="split-breakdown"><SplitPerson name="Me (You)" amount={equal.me} note={paidBy==='me'?'Your share · you paid':'Your share'}/>{selectedFriends.map(id=>{const friend=boot.friends.find(f=>f.id===id)!;return <SplitPerson key={id} name={friend.name} amount={equal.friends[id]} note={paidBy===id?'They paid':'Their share'}/>;})}</div>:<div className="unequal-grid"><label>Me<input aria-label="My split amount" inputMode="decimal" value={customAmounts.me||''} onChange={e=>setCustomAmounts(current=>({...current,me:e.target.value}))}/></label>{selectedFriends.map(id=>{const friend=boot.friends.find(f=>f.id===id)!;return <label key={id}>{friend.name}<input aria-label={`Split amount for ${friend.name}`} inputMode="decimal" value={customAmounts[id]||''} onChange={e=>setCustomAmounts(current=>({...current,[id]:e.target.value}))}/></label>;})}<div className={'split-total '+(Math.abs(customTotal-total)<=0.01?'ok':'bad')}><span>Split total</span><b>{money(customTotal)} / {money(total)}</b></div></div>}</>}</>}</section>}
    <div className="save-bar"><div><small>Total</small><b>{money(Number(amount)||0)}</b></div><button className="save-button" disabled={saving} type="submit">{saving?'Saving…':'Save transaction'}</button></div>
  </form>;
}
// Chip input for free-form tags: Enter, comma or leaving the field adds a chip; × or Backspace removes one.
// Suggestions are the user's existing tags that contain what was typed.
function TagInput({label,tags,suggestions,onChange}:{label:string;tags:string[];suggestions:string[];onChange:(tags:string[])=>void}){
  const [text,setText]=useState(''); const [error,setError]=useState('');
  const query=normalizeTag(text);
  const matches=query?suggestions.filter(name=>name!==query&&!tags.includes(name)&&name.includes(query)).slice(0,6):[];
  const add=(raw:string)=>{const name=normalizeTag(raw);setText('');if(!name||tags.includes(name))return;if(tags.length>=MAX_TAGS){setError(`Up to ${MAX_TAGS} tags per transaction.`);return;}setError('');onChange([...tags,name]);};
  const remove=(name:string)=>{setError('');onChange(tags.filter(tag=>tag!==name));};
  return <div className="tag-input">
    <div className="tag-input-box">{tags.map(name=><span className="tag-chip" key={name}>#{name}<button type="button" aria-label={`Remove tag ${name}`} onClick={()=>remove(name)}>×</button></span>)}<input aria-label={label} value={text} placeholder={tags.length?'Add tag':'Add a tag, e.g. goa-trip'} enterKeyHint="done" autoCapitalize="none" autoComplete="off" onChange={e=>{const value=e.target.value;if(value.endsWith(','))add(value.slice(0,-1));else setText(value);}} onKeyDown={e=>{if(e.key==='Enter'&&text.trim()){e.preventDefault();add(text);}else if(e.key==='Backspace'&&!text&&tags.length)remove(tags[tags.length-1]);}} onBlur={()=>{if(text.trim())add(text);}}/></div>
    {(matches.length>0||(query&&!tags.includes(query)))&&<div className="tag-suggestions" role="group" aria-label="Tag suggestions">{matches.map(name=><button type="button" key={name} aria-label={`Use tag ${name}`} onMouseDown={e=>e.preventDefault()} onClick={()=>add(name)}>#{name}</button>)}{query&&!tags.includes(query)&&<button type="button" className="tag-new" aria-label={`Add tag ${query}`} onMouseDown={e=>e.preventDefault()} onClick={()=>add(query)}>＋ #{query}</button>}</div>}
    {error&&<small className="inline-error" role="alert">{error}</small>}
  </div>;
}

function SplitPerson({name,amount,note}:{name:string;amount:number;note:string}){return <div className="split-person"><div className="person-avatar">{name[0]}</div><div><b>{name}</b><small>{note}</small></div><strong>{money(amount)}</strong></div>;}

function normalizedPhone(phone:string){const digits=phone.replace(/\D/g,'');return digits.length===10?`91${digits}`:digits;}
function reminderText(friend:Friend){return `Hi ${friend.name}, just a reminder that ${money(Number(friend.owed||0))} is pending from our shared expenses. Please send it when convenient. — ExpensePilot`;}

function Friends({friends,receivable,payable,onChanged}:{friends:Friend[];receivable:number;payable:number;onChanged:()=>void}){
  const [open,setOpen]=useState(false); const [name,setName]=useState(''); const [phone,setPhone]=useState(''); const [email,setEmail]=useState(''); const [saving,setSaving]=useState(false); const [error,setError]=useState(''); const [editing,setEditing]=useState<string|null>(null); const [editPhone,setEditPhone]=useState('');
  const pickContact=async()=>{setError('');const contacts=(navigator as any).contacts;if(!contacts?.select){setError('Contact picker is not supported in this browser. Enter the phone number manually.');return;}try{const picked=await contacts.select(['name','tel','email'],{multiple:false});const contact=picked?.[0];if(contact){setName(contact.name?.[0]||'');setPhone(contact.tel?.[0]||'');setEmail(contact.email?.[0]||'');setOpen(true);}}catch{/* user cancelled */}};
  const add=async(e:FormEvent)=>{e.preventDefault();setError('');if(!name.trim()){setError('Friend name is required.');return;}setSaving(true);try{await requestJson<Friend>('/friends',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:name.trim(),phone:phone.trim()||null,email:email.trim()||null})});setName('');setPhone('');setEmail('');setOpen(false);onChanged();}catch(cause){setError(cause instanceof Error?cause.message:'Could not add friend.');}finally{setSaving(false);}};
  const savePhone=async(friend:Friend)=>{if(!editPhone.trim())return;setSaving(true);try{await requestJson<Friend>('/friends/'+encodeURIComponent(friend.id),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({phone:editPhone.trim()})});setEditing(null);setEditPhone('');onChanged();}catch(cause){setError(cause instanceof Error?cause.message:'Could not save contact.');}finally{setSaving(false);}};
  return <div className="stack"><section className="friends-hero"><div><div className="eyebrow">Good friends share expenses</div><h1>Friends</h1><p>Split fairly and send a payment reminder when needed.</p></div><div className="friends-art">👯‍♀️🥂</div></section><div className="balance-grid"><Metric label="You are owed" value={money(receivable)} tone="mint"/><Metric label="You owe" value={money(payable)} tone="pink"/></div><div className="friend-actions"><button className="primary-wide" onClick={()=>setOpen(value=>!value)}>＋ Add friend</button><button className="contact-button" type="button" onClick={()=>void pickContact()}>☏ Pick from contacts</button></div>{error&&<div className="form-error" role="alert">{error}</div>}{open&&<form className="form-card friend-form" onSubmit={add}><label>Name<input aria-label="Friend name" value={name} onChange={e=>setName(e.target.value)} placeholder="Friend name"/></label><div className="two-col"><label>Phone<input aria-label="Friend phone" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="+91…"/></label><label>Email<input aria-label="Friend email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="Optional"/></label></div><button className="save-button" disabled={saving}>{saving?'Saving…':'Save friend'}</button></form>}<section className="friend-list">{friends.length===0?<div className="mini-empty">No friends added yet.</div>:friends.map((friend,i)=>{const owed=Number(friend.owed||0);const owes=Number(friend.owes||0);const text=encodeURIComponent(reminderText(friend));const phoneDigits=friend.phone?normalizedPhone(friend.phone):'';return <article key={friend.id}><div className={'person-avatar shade'+i}>{friend.name[0]}</div><div className="friend-copy"><b>{friend.name}</b>{owed>0?<small>You are owed <span>{money(owed)}</span></small>:owes>0?<small>You owe <em>{money(owes)}</em></small>:<small>No outstanding balance</small>}{friend.phone&&<small>{friend.phone}</small>}{editing===friend.id&&<div className="inline-contact"><input aria-label={`Phone for ${friend.name}`} value={editPhone} onChange={e=>setEditPhone(e.target.value)} placeholder="+91…"/><button type="button" onClick={()=>void savePhone(friend)} disabled={saving}>Save</button></div>}</div><div className="friend-reminders">{owed>0&&phoneDigits&&<><a aria-label={`Remind ${friend.name} on WhatsApp`} href={`https://wa.me/${phoneDigits}?text=${text}`} target="_blank" rel="noreferrer">WhatsApp</a><a aria-label={`Remind ${friend.name} by SMS`} href={`sms:${friend.phone}?body=${text}`}>SMS</a></>}{owed>0&&!phoneDigits&&<button type="button" onClick={()=>{setEditing(friend.id);setEditPhone(friend.phone||'');}}>Add contact</button>}</div></article>;})}</section><section className="quote-card">“Money conversations should feel simple, not stressful.” <span>🌷</span></section></div>;
}

function Categories({categories,onCreated}:{categories:Category[];onCreated:(category:Category)=>void}){
  const [name,setName]=useState('');const [limit,setLimit]=useState('');const [open,setOpen]=useState(false);const [error,setError]=useState('');const [saving,setSaving]=useState(false);
  const create=async(e:FormEvent)=>{e.preventDefault();setError('');if(!name.trim()){setError('Enter a category name.');return;}if(limit&&(!Number.isFinite(Number(limit))||Number(limit)<=0)){setError('Monthly limit must be a positive amount.');return;}setSaving(true);try{const created=await requestJson<Category>('/categories',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:name.trim(),monthlyLimit:limit?Number(limit):null,icon:'✨',kind:'expense'})});onCreated(created);setName('');setLimit('');setOpen(false);}catch(cause){setError(cause instanceof Error?cause.message:'Could not create category.');}finally{setSaving(false);}};
  return <div className="stack"><section className="page-intro compact"><div><div className="eyebrow">Make it yours</div><h1>Categories</h1><p>Create the structure that matches your life.</p></div><span className="mini-illustration">🌈</span></section><button className="primary-wide" onClick={()=>setOpen(!open)}>＋ Add category</button>{open&&<form className="form-card category-form" onSubmit={create}><label>Name<input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Family"/></label><label>Monthly limit<input value={limit} inputMode="decimal" onChange={e=>setLimit(e.target.value)} placeholder="Optional"/></label>{error&&<div className="form-error" role="alert">{error}</div>}<button className="save-button" disabled={saving}>{saving?'Creating…':'Create category'}</button></form>}<section className="category-list">{categories.length===0?<div className="mini-empty">No categories yet.</div>:categories.map(c=><article key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><div><b>{c.name}</b><small>{c.subcategories.length} subcategories {c.monthlyLimit?'· '+money(Number(c.monthlyLimit))+' limit':''}</small></div></article>)}</section><MerchantRules/></div>;
}

// Rules are created by changing a category in Review. To edit one, delete it and recategorize a transaction again.
function MerchantRules(){
  const [rules,setRules]=useState<MerchantRule[]|null>(null);const [error,setError]=useState('');const [deleting,setDeleting]=useState<string|null>(null);
  useEffect(()=>{let active=true;requestJson<MerchantRule[]>('/merchant-rules').then(result=>{if(active)setRules(Array.isArray(result)?result:[]);}).catch(cause=>{if(active){setRules([]);setError(cause instanceof Error?cause.message:'Could not load rules.');}});return()=>{active=false;};},[]);
  const remove=async(rule:MerchantRule)=>{setDeleting(rule.id);setError('');try{await requestJson('/merchant-rules/'+encodeURIComponent(rule.id),{method:'DELETE'});setRules(current=>(current||[]).filter(item=>item.id!==rule.id));}catch(cause){setError(cause instanceof Error?cause.message:'Could not delete rule.');}finally{setDeleting(null);}};
  return <section className="merchant-rules" aria-label="Merchant rules"><div className="section-head"><div><small>Learned from your Review changes</small><h2>Merchant rules</h2></div></div><p className="merchant-rules-note">When you change a category in Review, new transactions from that merchant get the same category pre-filled. You still approve them. To change a rule, delete it and recategorize a transaction.</p>{error&&<div className="form-error" role="alert">{error}</div>}{rules===null?<div className="mini-empty">Loading rules…</div>:rules.length===0?<div className="mini-empty">No rules yet. Change a category in Review to create one.</div>:<ul className="merchant-rule-list">{rules.map(rule=><li key={rule.id}><div><b>{rule.merchantName}</b><small>→ {rule.category.icon?rule.category.icon+' ':''}{rule.category.name}{rule.subcategory?` › ${rule.subcategory.name}`:''}</small></div><button type="button" aria-label={`Delete rule for ${rule.merchantName}`} disabled={deleting===rule.id} onClick={()=>void remove(rule)}>{deleting===rule.id?'Deleting…':'Delete'}</button></li>)}</ul>}</section>;
}

function titleCase(value:string){return value.toLowerCase().replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase());}
function transactionTone(type:string){if(type==='INCOME'||type==='REFUND')return 'tx-green';if(type==='INVESTMENT')return 'tx-purple';if(type==='TRANSFER')return 'tx-blue';return 'tx-pink';}
function transactionEmoji(type:string,icon?:string){if(type==='TRANSFER')return '↔️';if(icon)return icon;if(type==='INCOME')return '💰';if(type==='INVESTMENT')return '📈';if(type==='REFUND')return '↩️';return '💳';}
function merchantEmoji(name?:string){const n=(name||'').toLowerCase();if(n.includes('swiggy')||n.includes('zomato'))return '🍜';if(n.includes('amazon'))return '📦';if(n.includes('uber'))return '🚕';return '💳';}

export default App;
