import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

const API = import.meta.env.VITE_API_URL ?? '.';
const apiUrl = (path:string) => API === '.' ? `.${path}` : `${API.replace(/\/$/, '')}${path}`;

type Category = { id:string; name:string; icon?:string; kind?:string; monthlyLimit?:number|null; subcategories:{id:string;name:string;monthlyLimit?:number|null}[] };
type Friend = { id:string; name:string; owed?:number };
type Account = { id:string; name:string; maskedId?:string; provider?:string };
type Bootstrap = {
  user:{name:string;email?:string;picture?:string|null};
  categories:Category[];
  friends:Friend[];
  accounts:Account[];
  gmail?:{lastSyncAt?:string|null;gmailConnectedAt?:string|null}|null;
};
type Dashboard = { income:number; expenses:number; investments:number; saved:number; receivable:number; payable:number; pending:number; budget:number; budgetUsedPercent:number };
type Split = {id:string;label:string;amount:number;isUser:boolean;friendId?:string|null;friend?:{name:string}};
type Transaction = {
  id:string;
  amount:number;
  currency?:string;
  type:string;
  reviewStatus:string;
  description:string;
  merchant?:string;
  occurredAt:string;
  note?:string|null;
  category?:{id?:string;name:string;icon?:string}|null;
  subcategory?:{id?:string;name:string}|null;
  account?:{id?:string;name:string;maskedId?:string}|null;
  splits?:Split[];
};
type ReviewItem = Transaction & { importedMessage?:{confidence?:string;sender?:string;subject?:string} };
type AppTab = 'home'|'transactions'|'review'|'add'|'friends'|'categories';

type SyncResult = { imported?:number; duplicates?:number; alreadyImported?:number; unparsed?:number; ignoredNonBank?:number; checked?:number; candidateMessages?:number; error?:string };

const emptyDashboard: Dashboard = { income:0, expenses:0, investments:0, saved:0, receivable:0, payable:0, pending:0, budget:80000, budgetUsedPercent:0 };
const money = (value:number) => new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR', maximumFractionDigits:0 }).format(Number(value) || 0);
const dateLabel = (value:string) => new Intl.DateTimeFormat('en-IN', { day:'numeric', month:'short', year:'numeric' }).format(new Date(value));

async function requestJson<T>(path:string, init?:RequestInit):Promise<T> {
  const response = await fetch(apiUrl(path), { cache:'no-store', ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as any)?.error || `Request failed (${response.status})`);
  return body as T;
}

function applyApprovedTransaction(dashboard:Dashboard, tx:Transaction, direction:1|-1):Dashboard {
  const next = {...dashboard, pending:Math.max(0, dashboard.pending - direction)};
  const amount = Number(tx.amount) || 0;
  if (tx.type === 'INCOME') next.income += direction * amount;
  if (tx.type === 'INVESTMENT') next.investments += direction * amount;
  if (tx.type === 'EXPENSE') next.expenses += direction * amount;
  if (tx.type === 'FRIEND_EXPENSE') {
    const mySplit = tx.splits?.find(split => split.isUser);
    const myAmount = mySplit ? Number(mySplit.amount) : amount;
    next.expenses += direction * myAmount;
    next.receivable += direction * (tx.splits || []).filter(split => !split.isUser).reduce((sum, split) => sum + Number(split.amount), 0);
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
  const autoSyncStarted = useRef(false);
  const tagQueues = useRef<Map<string,Promise<void>>>(new Map());
  const tagVersions = useRef<Record<string,number>>({});

  const loadAll = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      const [b,d,r,t] = await Promise.all([
        requestJson<Bootstrap>('/bootstrap'),
        requestJson<Dashboard>('/dashboard'),
        requestJson<ReviewItem[]>('/review'),
        requestJson<Transaction[]>('/transactions'),
      ]);
      setBoot(b);
      setDashboard(d);
      setReview(r);
      setTransactions(t);
      setError('');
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
      void loadAll(false);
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

  const tagReview = (id:string, categoryId:string, subcategoryId = '') => {
    if (!boot || !categoryId) return;
    const category = boot.categories.find(item => item.id === categoryId);
    if (!category) return;
    const subcategory = subcategoryId ? category.subcategories.find(item => item.id === subcategoryId) : undefined;
    const nextCategory = { id:category.id, name:category.name, icon:category.icon };
    const nextSubcategory = subcategory ? { id:subcategory.id, name:subcategory.name } : null;

    setReview(current => current.map(item => item.id === id ? {...item, category:nextCategory, subcategory:nextSubcategory} : item));
    setTransactions(current => current.map(item => item.id === id ? {...item, category:nextCategory, subcategory:nextSubcategory} : item));
    setTagging(current => new Set(current).add(id));

    const version = (tagVersions.current[id] || 0) + 1;
    tagVersions.current[id] = version;
    const previous = tagQueues.current.get(id) || Promise.resolve();
    const task = previous.catch(() => undefined).then(async () => {
      await requestJson<{ok:boolean}>('/review/' + encodeURIComponent(id) + '/category', {
        method:'PATCH',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({ categoryId, subcategoryId:subcategoryId || null }),
      });
    });
    tagQueues.current.set(id, task);

    void task.catch(cause => {
      if (tagVersions.current[id] !== version) return;
      setStatus(cause instanceof Error ? cause.message : 'Could not save category.');
      void loadAll(false);
    }).finally(() => {
      if (tagVersions.current[id] === version) {
        setTagging(current => { const next = new Set(current); next.delete(id); return next; });
      }
      if (tagQueues.current.get(id) === task) tagQueues.current.delete(id);
    });
  };

  const approve = async (id:string, categoryId?:string, subcategoryId?:string) => {
    if (approving.has(id)) return;
    const item = review.find(tx => tx.id === id);
    if (!item) return;

    const finalCategoryId = categoryId || item.category?.id || '';
    const finalSubcategoryId = subcategoryId ?? item.subcategory?.id ?? '';
    const selectedCategory = finalCategoryId ? boot?.categories.find(category => category.id === finalCategoryId) : undefined;
    const selectedSubcategory = selectedCategory && finalSubcategoryId
      ? selectedCategory.subcategories.find(subcategory => subcategory.id === finalSubcategoryId)
      : undefined;
    const approvedItem:ReviewItem = {
      ...item,
      category:selectedCategory ? { id:selectedCategory.id, name:selectedCategory.name, icon:selectedCategory.icon } : item.category,
      subcategory:selectedSubcategory ? { id:selectedSubcategory.id, name:selectedSubcategory.name } : (finalSubcategoryId ? item.subcategory : null),
    };

    setApproving(current => new Set(current).add(id));
    setStatus('');
    setReview(current => current.filter(tx => tx.id !== id));
    setTransactions(current => current.map(tx => tx.id === id ? {...tx, reviewStatus:'APPROVED', category:approvedItem.category, subcategory:approvedItem.subcategory} : tx));
    setDashboard(current => applyApprovedTransaction(current, approvedItem, 1));

    try {
      await requestJson<{ok:boolean}>('/review/' + encodeURIComponent(id) + '/approve', {
        method:'PATCH',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({ categoryId:finalCategoryId || null, subcategoryId:finalSubcategoryId || null }),
      });
      setStatus('Transaction approved and category saved.');
      void loadAll(false);
    } catch (cause) {
      setReview(current => current.some(tx => tx.id === item.id) ? current : [item, ...current]);
      setTransactions(current => current.map(tx => tx.id === id ? {...tx, reviewStatus:'PENDING', category:item.category, subcategory:item.subcategory} : tx));
      setDashboard(current => applyApprovedTransaction(current, approvedItem, -1));
      setStatus(cause instanceof Error ? cause.message : 'Could not approve transaction.');
    } finally {
      setApproving(current => { const next = new Set(current); next.delete(id); return next; });
    }
  };

  const saveLimit = async (limit:number) => {
    if (!Number.isFinite(limit) || limit <= 0) throw new Error('Enter a valid monthly spending limit.');
    const previous = dashboard;
    const optimistic = {
      ...dashboard,
      budget:limit,
      budgetUsedPercent:Math.min(100, Math.round((dashboard.expenses / limit) * 100)),
    };
    setDashboard(optimistic);
    setSavingLimit(true);
    setStatus('');
    try {
      const result = await requestJson<{monthlySpendingLimit:number}>('/settings/monthly-spending-limit', {
        method:'PATCH',
        headers:{'content-type':'application/json'},
        body:JSON.stringify({ monthlySpendingLimit:limit }),
      });
      const persisted = Number(result.monthlySpendingLimit);
      setDashboard(current => ({
        ...current,
        budget:persisted,
        budgetUsedPercent:persisted > 0 ? Math.min(100, Math.round((current.expenses / persisted) * 100)) : 0,
      }));
      setStatus('Monthly spending limit saved.');
    } catch (cause) {
      setDashboard(previous);
      throw cause;
    } finally {
      setSavingLimit(false);
    }
  };

  const transactionCreated = (transaction:Transaction) => {
    setTransactions(current => [transaction, ...current.filter(item => item.id !== transaction.id)]);
    setDashboard(current => applyApprovedTransaction({...current, pending:current.pending + 1}, transaction, 1));
    setTab('transactions');
    setStatus('Transaction saved.');
    void loadAll(false);
  };

  const categoryCreated = (category:Category) => {
    setBoot(current => current ? ({
      ...current,
      categories:[...current.categories.filter(item => item.id !== category.id), category].sort((a,b) => a.name.localeCompare(b.name)),
    }) : current);
    setStatus('Category created.');
  };

  if (loading && !boot) return <LoadingShell />;

  if (!boot) {
    return <div className="app-shell"><main className="screen"><section className="empty app-error">⚠️<h3>Could not load ExpensePilot</h3><p>{error || 'Please try again.'}</p><button className="primary-wide" onClick={()=>void loadAll(true)}>Try again</button></section></main></div>;
  }

  const initial = boot.user.name?.trim()?.[0]?.toUpperCase() || 'U';

  return (
    <div className="app-shell">
      <div className="blob blob-a" /><div className="blob blob-b" /><div className="blob blob-c" />
      <header className="brandbar">
        <div className="brand-copy"><div className="brand">Expense<span>Pilot</span></div><div className="tagline">Small spends. Brighter tomorrows.</div></div>
        <div className="header-actions">
          <button className="sync-button" type="button" onClick={()=>void syncEmail(false)} disabled={syncing} aria-label="Sync bank transactions from Gmail">{syncing ? '↻ Syncing…' : '↻ Sync'}</button>
          <div className="avatar" title={boot.user.name}>{initial}</div>
        </div>
      </header>

      {(status || error) && <div className={'app-status '+(error?'error':'')} role="status"><span>{error || status}</span><button type="button" aria-label="Dismiss message" onClick={()=>{setStatus('');setError('')}}>×</button></div>}

      <main className="screen">
        {tab === 'home' && <Home boot={boot} dashboard={dashboard} onReview={()=>setTab('review')} onAdd={()=>setTab('add')} onTransactions={()=>setTab('transactions')} onSaveLimit={saveLimit} savingLimit={savingLimit} />}
        {tab === 'transactions' && <Transactions items={transactions} />}
        {tab === 'review' && <Review items={review} categories={boot.categories} pending={dashboard.pending} approving={approving} tagging={tagging} onTag={tagReview} onApprove={approve} />}
        {tab === 'add' && <AddTransaction boot={boot} onSaved={transactionCreated} />}
        {tab === 'friends' && <Friends friends={boot.friends} receivable={dashboard.receivable} payable={dashboard.payable} />}
        {tab === 'categories' && <Categories categories={boot.categories} onCreated={categoryCreated} />}
      </main>

      <nav className="bottom-nav six-nav" aria-label="Main navigation">
        <Nav active={tab==='home'} icon="⌂" label="Home" onClick={()=>setTab('home')} />
        <Nav active={tab==='transactions'} icon="↕" label="Transactions" onClick={()=>setTab('transactions')} />
        <Nav active={tab==='review'} icon="▤" label="Review" badge={review.length || dashboard.pending} onClick={()=>setTab('review')} />
        <button className="fab" aria-label="Add transaction" onClick={()=>setTab('add')}>＋</button>
        <Nav active={tab==='friends'} icon="♟" label="Friends" onClick={()=>setTab('friends')} />
        <Nav active={tab==='categories'} icon="◫" label="Categories" onClick={()=>setTab('categories')} />
      </nav>
    </div>
  );
}

function LoadingShell(){
  return <div className="app-shell"><header className="brandbar"><div className="brand">Expense<span>Pilot</span></div></header><main className="screen"><div className="loading-card"><span className="spinner"/>Loading your money…</div></main></div>;
}

function Nav({active,icon,label,badge,onClick}:{active:boolean;icon:string;label:string;badge?:number;onClick:()=>void}) {
  return <button className={'nav-item '+(active?'active':'')} aria-label={label} onClick={onClick}><span className="nav-icon">{icon}{badge ? <b>{badge}</b>:null}</span><small>{label}</small></button>;
}

function Home({boot,dashboard,onReview,onAdd,onTransactions,onSaveLimit,savingLimit}:{boot:Bootstrap;dashboard:Dashboard;onReview:()=>void;onAdd:()=>void;onTransactions:()=>void;onSaveLimit:(limit:number)=>Promise<void>;savingLimit:boolean}) {
  const [editingLimit,setEditingLimit] = useState(false);
  const [limitValue,setLimitValue] = useState(String(dashboard.budget || ''));
  const [limitError,setLimitError] = useState('');
  useEffect(()=>{ if(!editingLimit) setLimitValue(String(dashboard.budget || '')); },[dashboard.budget,editingLimit]);

  const submitLimit = async (event:FormEvent) => {
    event.preventDefault();
    setLimitError('');
    try {
      await onSaveLimit(Number(limitValue));
      setEditingLimit(false);
    } catch (cause) {
      setLimitError(cause instanceof Error ? cause.message : 'Could not save limit.');
    }
  };

  return <div className="stack">
    <section className="hero">
      <div className="eyebrow">Hello, {boot.user.name} ✨</div>
      <h1>Make your money<br/><em>feel lighter.</em></h1>
      <p>One calm place for spending, saving and shared expenses.</p>
      <div className="hero-art">🌿<span>☕</span>🌼</div>
    </section>

    <section className="month-card">
      <div className="section-head"><strong>This month</strong><button className="link-button" onClick={onTransactions}>All transactions →</button></div>
      <div className="metric-grid">
        <Metric label="Income" value={money(dashboard.income)} tone="mint"/>
        <Metric label="Spent" value={money(dashboard.expenses)} tone="pink"/>
        <Metric label="Saved" value={money(dashboard.saved)} tone="yellow"/>
      </div>
      <div className="budget">
        <div className="budget-title-row"><b>Monthly spending</b><span>{money(dashboard.expenses)} / {money(dashboard.budget)}</span></div>
        <div className="track"><i style={{width:dashboard.budgetUsedPercent+'%'}} /></div>
        <div className="budget-note">🎯 <b>{Math.max(0,100-dashboard.budgetUsedPercent)}% left</b> before your limit</div>
        {!editingLimit ? <div className="budget-limit-row"><div><small>Monthly spending limit</small><b>{money(dashboard.budget)}</b></div><button type="button" className="budget-edit" onClick={()=>setEditingLimit(true)}>Edit limit</button></div>
        : <form className="budget-limit-form" onSubmit={submitLimit}><label><small>Monthly spending limit</small><div className="limit-input"><span>₹</span><input aria-label="Monthly spending limit" inputMode="decimal" value={limitValue} onChange={e=>setLimitValue(e.target.value)} autoFocus /></div></label><div className="limit-actions"><button type="submit" disabled={savingLimit}>{savingLimit?'Saving…':'Save'}</button><button type="button" onClick={()=>{setEditingLimit(false);setLimitError('');setLimitValue(String(dashboard.budget))}}>Cancel</button></div>{limitError&&<small className="inline-error" role="alert">{limitError}</small>}</form>}
      </div>
    </section>

    <div className="section-title"><h2>Your categories</h2></div>
    <section className="category-row">
      {boot.categories.filter(c=>c.kind!=='income').slice(0,4).map((c,i)=><div className={'cat-card c'+i} key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><b>{c.name}</b><small>{c.subcategories.length} subcategories</small></div>)}
      {boot.categories.filter(c=>c.kind!=='income').length===0 && <div className="mini-empty">No expense categories yet.</div>}
    </section>

    <div className="section-title"><h2>Quick actions</h2></div>
    <section className="quick-grid">
      <button className="quick-card" onClick={onReview}><span className="quick-emoji">💌</span><div><b>Review transactions</b><small>{dashboard.pending} waiting for review</small></div><i>→</i></button>
      <button className="quick-card green" onClick={onAdd}><span className="quick-emoji">＋</span><div><b>Add transaction</b><small>Expense, income or investment</small></div><i>→</i></button>
    </section>

    <section className="friend-summary">
      <div><small>You are owed</small><b className="positive">{money(dashboard.receivable)}</b></div><span>↔</span><div><small>You owe</small><b className="negative">{money(dashboard.payable)}</b></div>
    </section>
  </div>;
}

function Metric({label,value,tone}:{label:string;value:string;tone:string}) { return <div className={'metric '+tone}><small>{label}</small><b>{value}</b></div>; }

function Transactions({items}:{items:Transaction[]}) {
  const [filter,setFilter] = useState<'ALL'|'EXPENSE'|'INCOME'|'INVESTMENT'|'TRANSFER'>('ALL');
  const [query,setQuery] = useState('');
  const visible = useMemo(() => items.filter(item => {
    const matchesType = filter === 'ALL' || item.type === filter || (filter === 'EXPENSE' && item.type === 'FRIEND_EXPENSE');
    const haystack = [item.description,item.merchant,item.category?.name,item.subcategory?.name,item.account?.name].filter(Boolean).join(' ').toLowerCase();
    return matchesType && haystack.includes(query.trim().toLowerCase());
  }),[items,filter,query]);

  return <div className="stack">
    <section className="page-intro transactions-intro"><div><div className="eyebrow">Everything in one place</div><h1>Transactions</h1><p>{items.length} total record{items.length===1?'':'s'} across income, expenses, investments and transfers.</p></div><span className="mini-illustration">🧾✨</span></section>
    <div className="transaction-search"><span>⌕</span><input aria-label="Search transactions" placeholder="Search merchant, category or account" value={query} onChange={e=>setQuery(e.target.value)} /></div>
    <div className="filter-pills transaction-filters" role="tablist" aria-label="Transaction filters">{(['ALL','EXPENSE','INCOME','INVESTMENT','TRANSFER'] as const).map(value=><button key={value} role="tab" aria-selected={filter===value} className={filter===value?'selected':''} onClick={()=>setFilter(value)}>{value==='ALL'?'All':titleCase(value)}</button>)}</div>
    <section className="transaction-list">
      {visible.length===0 && <div className="empty">🪴<h3>No transactions found</h3><p>{items.length ? 'Try another filter or search.' : 'Sync Gmail or add your first transaction.'}</p></div>}
      {visible.map(item=><article className="transaction-card" key={item.id}><div className={'transaction-icon '+transactionTone(item.type)}>{transactionEmoji(item.type,item.category?.icon)}</div><div className="transaction-main"><div className="row transaction-title-row"><b>{item.merchant || item.description}</b><strong className={item.type==='INCOME'?'amount-in':'amount-out'}>{item.type==='INCOME'?'+':'-'}{money(Number(item.amount))}</strong></div><div className="transaction-meta"><span>{dateLabel(item.occurredAt)}</span><span>•</span><span>{item.category?.name || titleCase(item.type)}</span>{item.subcategory?.name && <><span>•</span><span>{item.subcategory.name}</span></>}</div><div className="transaction-bottom"><small>{item.account?.name || 'No account'}{item.account?.maskedId?' '+item.account.maskedId:''}</small><span className={'status-chip '+item.reviewStatus.toLowerCase()}>{titleCase(item.reviewStatus)}</span></div>{!!item.splits?.length && <div className="split-summary">👯 Split with {item.splits.filter(s=>!s.isUser).length} friend{item.splits.filter(s=>!s.isUser).length===1?'':'s'}</div>}</div></article>)}
    </section>
  </div>;
}

function Review({items,categories,pending,onApprove,onTag,approving,tagging}:{items:ReviewItem[];categories:Category[];pending:number;onApprove:(id:string,categoryId?:string,subcategoryId?:string)=>Promise<void>;onTag:(id:string,categoryId:string,subcategoryId?:string)=>void;approving:Set<string>;tagging:Set<string>}) {
  const [filter,setFilter] = useState<'all'|'attention'|'duplicates'>('all');
  const needsAttention = items.filter(item => (item.importedMessage?.confidence || 'medium') !== 'high');
  const visibleItems = filter === 'all' ? items : filter === 'attention' ? needsAttention : [];

  return <div className="stack">
    <section className="page-intro review-intro"><div className="review-intro-copy"><div className="eyebrow">Review · tag · approve</div><h1>Review Inbox <sup>{pending}</sup></h1><p>Choose the category for each amount, then approve it. Category changes save automatically.</p></div><span className="mini-illustration">💌🏷️</span></section>
    <div className="filter-pills" role="tablist" aria-label="Review filters"><button role="tab" aria-selected={filter==='all'} className={filter==='all'?'selected':''} onClick={()=>setFilter('all')}>All <b>{items.length}</b></button><button role="tab" aria-selected={filter==='attention'} className={filter==='attention'?'selected':''} onClick={()=>setFilter('attention')}>Needs attention <b>{needsAttention.length}</b></button><button role="tab" aria-selected={filter==='duplicates'} className={filter==='duplicates'?'selected':''} onClick={()=>setFilter('duplicates')}>Duplicates <b>0</b></button></div>
    <section className="review-list">
      {visibleItems.length===0 && <div className="empty">🎉<h3>{filter==='duplicates'?'No duplicates found':'You’re all caught up'}</h3><p>{filter==='duplicates'?'Duplicate bank alerts are skipped during sync.':'No transactions waiting in this view.'}</p></div>}
      {visibleItems.map(item => {
        const categoryOptions = categories.filter(category => item.type === 'INCOME' ? category.kind === 'income' || category.name === 'Salary' : category.kind !== 'income');
        const selectedCategory = categoryOptions.find(category => category.id === item.category?.id);
        const canApprove = categoryOptions.length === 0 || Boolean(selectedCategory);
        const isSavingTag = tagging.has(item.id);
        return <article className="review-card review-card-v2" key={item.id}>
          <div className="review-card-head">
            <div className="review-merchant-block"><div className="merchant-logo">{merchantEmoji(item.merchant)}</div><div className="review-merchant-copy"><b>{item.merchant||item.description}</b><small>{dateLabel(item.occurredAt)} · {item.account?.name || 'Bank email'}</small></div></div>
            <strong className="review-amount">{money(Number(item.amount))}</strong>
          </div>
          <div className="review-context-row"><span className="confidence">✦ {item.importedMessage?.confidence || 'medium'} confidence</span><span className="review-source">Imported from Gmail</span></div>
          <div className="review-tag-panel">
            <div className="review-tag-heading"><div><b>Tag this amount</b><small>Pick the category this transaction belongs to</small></div><span className={'review-tag-state '+(isSavingTag?'saving':'')}>{isSavingTag?'Saving…':'Auto-save'}</span></div>
            <div className="review-category-chips" aria-label={`Categories for ${item.merchant||item.description}`}>
              {categoryOptions.map(category => <button type="button" key={category.id} className={'review-category-chip '+(selectedCategory?.id===category.id?'selected':'')} aria-pressed={selectedCategory?.id===category.id} onClick={()=>onTag(item.id,category.id,'')}><span>{category.icon||'✨'}</span>{category.name}</button>)}
            </div>
            {selectedCategory?.subcategories.length ? <label className="review-subcategory">Subcategory<select aria-label={`Subcategory for ${item.merchant||item.description}`} value={item.subcategory?.id || ''} onChange={event=>onTag(item.id,selectedCategory.id,event.target.value)}><option value="">No subcategory</option>{selectedCategory.subcategories.map(subcategory=><option key={subcategory.id} value={subcategory.id}>{subcategory.name}</option>)}</select></label> : null}
            {!canApprove && <div className="review-uncategorized-note">Choose a category before approving this amount.</div>}
          </div>
          <button className="approve approve-wide" aria-label="Approve" disabled={approving.has(item.id) || !canApprove} onClick={()=>void onApprove(item.id,item.category?.id,item.subcategory?.id)}>{approving.has(item.id)?'Approving…':'Approve & save category →'}</button>
        </article>;
      })}
    </section>
  </div>;
}

function AddTransaction({boot,onSaved}:{boot:Bootstrap;onSaved:(transaction:Transaction)=>void}) {
  type TxType = 'EXPENSE'|'INCOME'|'TRANSFER'|'INVESTMENT';
  const [type,setType]=useState<TxType>('EXPENSE');
  const [amount,setAmount]=useState('');
  const [description,setDescription]=useState('');
  const relevantCategories = boot.categories.filter(c => type === 'INCOME' ? c.kind === 'income' || c.name === 'Salary' : c.kind !== 'income');
  const [categoryId,setCategoryId]=useState(relevantCategories[0]?.id || boot.categories[0]?.id || '');
  const category=boot.categories.find(c=>c.id===categoryId);
  const [subcategoryId,setSubcategoryId]=useState('');
  const [accountId,setAccountId]=useState(boot.accounts[0]?.id || '');
  const [split,setSplit]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const splitFriends = boot.friends.slice(0,2);
  const participantCount = 1 + splitFriends.length;
  const total = Number(amount) || 0;
  const baseShare = participantCount > 0 ? Math.floor((total / participantCount) * 100) / 100 : total;
  const myShare = Math.round((total - baseShare * splitFriends.length) * 100) / 100;

  useEffect(()=>{
    const available = boot.categories.filter(c => type === 'INCOME' ? c.kind === 'income' || c.name === 'Salary' : c.kind !== 'income');
    if (!available.some(c => c.id === categoryId)) setCategoryId(available[0]?.id || boot.categories[0]?.id || '');
    if (type !== 'EXPENSE') setSplit(false);
  },[type,boot.categories,categoryId]);
  useEffect(()=>{ setSubcategoryId(category?.subcategories[0]?.id||''); },[categoryId,category]);
  useEffect(()=>{ if(accountId && !boot.accounts.some(a=>a.id===accountId)) setAccountId(boot.accounts[0]?.id||''); },[boot.accounts,accountId]);

  const submit=async(e:FormEvent)=>{
    e.preventDefault(); setError('');
    if(!Number(amount) || Number(amount)<=0){setError('Enter a valid amount.');return;}
    if(!description.trim()){setError('Add a description.');return;}
    const payload:any={amount:Number(amount),description:description.trim(),categoryId:categoryId||null,subcategoryId:subcategoryId||null,accountId:accountId||null,type};
    if(type==='EXPENSE' && split && splitFriends.length) payload.split=[{label:'Me',amount:myShare,isUser:true},...splitFriends.map(f=>({label:f.name,amount:baseShare,friendId:f.id,isUser:false}))];
    setSaving(true);
    try {
      const transaction = await requestJson<Transaction>('/transactions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
      onSaved(transaction);
      setAmount(''); setDescription('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save this transaction.'); }
    finally { setSaving(false); }
  };

  const title = type === 'EXPENSE' ? 'Add expense' : type === 'INCOME' ? 'Add income' : type === 'TRANSFER' ? 'Add transfer' : 'Add investment';
  return <form className="stack" onSubmit={submit}>
    <section className="page-intro compact"><div><div className="eyebrow">New transaction</div><h1>{title}</h1></div><span className="mini-illustration">🧾🌸</span></section>
    <div className="type-tabs" role="tablist" aria-label="Transaction type">{([['EXPENSE','Expense'],['INCOME','Income'],['TRANSFER','Transfer'],['INVESTMENT','Investment']] as [TxType,string][]).map(([value,label])=><button key={value} role="tab" aria-selected={type===value} type="button" className={type===value?'active':''} onClick={()=>setType(value)}>{label}</button>)}</div>
    <section className="form-card"><label>Amount<div className="money-input"><span>₹</span><input aria-label="Amount" value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal" placeholder="0"/></div></label><label>Description<input aria-label="Description" value={description} onChange={e=>setDescription(e.target.value)} placeholder="e.g. Dinner at Toit" /></label><div className="two-col"><label>Category<select aria-label="Category" value={categoryId} onChange={e=>setCategoryId(e.target.value)}>{relevantCategories.map(c=><option value={c.id} key={c.id}>{c.icon} {c.name}</option>)}</select></label><label>Subcategory<select aria-label="Subcategory" value={subcategoryId} onChange={e=>setSubcategoryId(e.target.value)}><option value="">None</option>{category?.subcategories.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label></div><label>Payment account<select aria-label="Payment account" value={accountId} onChange={e=>setAccountId(e.target.value)}><option value="">No account</option>{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name}{a.maskedId?' '+a.maskedId:''}</option>)}</select></label>{error && <div className="form-error" role="alert">{error}</div>}</section>
    {type==='EXPENSE' && splitFriends.length>0 && <section className="split-card"><div className="section-head"><div><small>Shared expense</small><h2>Split with friends</h2></div><label className="switch"><input aria-label="Split with friends" type="checkbox" checked={split} onChange={e=>setSplit(e.target.checked)}/><i/></label></div>{split && <><div className="split-methods"><button type="button" className="active">Split equally</button></div><SplitPerson name="Me (You)" amount={myShare} note="Your share"/>{splitFriends.map(f=><SplitPerson key={f.id} name={f.name} amount={baseShare} note="They owe you"/>)}</>}</section>}
    <div className="save-bar"><div><small>Total</small><b>{money(Number(amount)||0)}</b></div><button className="save-button" disabled={saving} type="submit">{saving?'Saving…':'Save transaction'}</button></div>
  </form>;
}

function SplitPerson({name,amount,note}:{name:string;amount:number;note:string}) { return <div className="split-person"><div className="person-avatar">{name[0]}</div><div><b>{name}</b><small>{note}</small></div><strong>{money(amount)}</strong></div>; }

function Friends({friends,receivable,payable}:{friends:Friend[];receivable:number;payable:number}) {
  return <div className="stack"><section className="friends-hero"><div><div className="eyebrow">Good friends share expenses</div><h1>Friends</h1><p>Keep the fun. Lose the awkward math.</p></div><div className="friends-art">👯‍♀️🥂</div></section><div className="balance-grid"><Metric label="You are owed" value={money(receivable)} tone="mint"/><Metric label="You owe" value={money(payable)} tone="pink"/></div><section className="friend-list">{friends.length===0?<div className="mini-empty">No shared expenses yet.</div>:friends.map((f,i)=><article key={f.id}><div className={'person-avatar shade'+i}>{f.name[0]}</div><div><b>{f.name}</b><small>{Number(f.owed||0)>0?<>You are owed <span>{money(Number(f.owed))}</span></>:'No outstanding balance'}</small></div></article>)}</section><section className="quote-card">“Money conversations should feel simple, not stressful.” <span>🌷</span></section></div>;
}

function Categories({categories,onCreated}:{categories:Category[];onCreated:(category:Category)=>void}) {
  const [name,setName]=useState('');
  const [limit,setLimit]=useState('');
  const [open,setOpen]=useState(false);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const create=async(e:FormEvent)=>{
    e.preventDefault(); setError('');
    if(!name.trim()){setError('Enter a category name.');return;}
    if(limit && (!Number.isFinite(Number(limit)) || Number(limit)<=0)){setError('Monthly limit must be a positive amount.');return;}
    setSaving(true);
    try{
      const created=await requestJson<Category>('/categories',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:name.trim(),monthlyLimit:limit?Number(limit):null,icon:'✨',kind:'expense'})});
      onCreated(created); setName(''); setLimit(''); setOpen(false);
    }catch(cause){ setError(cause instanceof Error ? cause.message : 'Could not create category.'); }
    finally{ setSaving(false); }
  };
  return <div className="stack"><section className="page-intro compact"><div><div className="eyebrow">Make it yours</div><h1>Categories</h1><p>Create the structure that matches your life.</p></div><span className="mini-illustration">🌈</span></section><button className="primary-wide" onClick={()=>setOpen(!open)}>＋ Add category</button>{open && <form className="form-card category-form" onSubmit={create}><label>Name<input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Family"/></label><label>Monthly limit<input value={limit} inputMode="decimal" onChange={e=>setLimit(e.target.value)} placeholder="Optional"/></label>{error&&<div className="form-error" role="alert">{error}</div>}<button className="save-button" disabled={saving}>{saving?'Creating…':'Create category'}</button></form>}<section className="category-list">{categories.length===0?<div className="mini-empty">No categories yet.</div>:categories.map(c=><article key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><div><b>{c.name}</b><small>{c.subcategories.length} subcategories {c.monthlyLimit ? '· '+money(Number(c.monthlyLimit))+' limit':''}</small></div></article>)}</section></div>;
}

function titleCase(value:string){ return value.toLowerCase().replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase()); }
function transactionTone(type:string){ if(type==='INCOME'||type==='REFUND')return 'tx-green'; if(type==='INVESTMENT')return 'tx-purple'; if(type==='TRANSFER')return 'tx-blue'; return 'tx-pink'; }
function transactionEmoji(type:string,icon?:string){ if(icon)return icon; if(type==='INCOME')return '💰'; if(type==='INVESTMENT')return '📈'; if(type==='TRANSFER')return '↔️'; if(type==='REFUND')return '↩️'; return '💳'; }
function merchantEmoji(name?:string){ const n=(name||'').toLowerCase(); if(n.includes('swiggy')||n.includes('zomato'))return '🍜'; if(n.includes('amazon'))return '📦'; if(n.includes('uber'))return '🚕'; return '💳'; }

export default App;
