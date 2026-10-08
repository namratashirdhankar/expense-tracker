import { FormEvent, useEffect, useMemo, useState } from 'react';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';

type Category = { id:string; name:string; icon?:string; kind?:string; monthlyLimit?:number|null; subcategories:{id:string;name:string}[] };
type Friend = { id:string; name:string; owed?:number };
type Account = { id:string; name:string; maskedId?:string };
type Bootstrap = { user:{name:string}; categories:Category[]; friends:Friend[]; accounts:Account[] };
type Dashboard = { income:number; expenses:number; investments:number; saved:number; receivable:number; payable:number; pending:number; budget:number; budgetUsedPercent:number };
type ReviewItem = { id:string; amount:number; merchant?:string; description:string; category?:{name:string}; subcategory?:{name:string}; account?:{name:string}; importedMessage?:{confidence:string} };
type Transaction = {
  id:string;
  amount:number;
  currency?:string;
  type:string;
  reviewStatus:string;
  description:string;
  merchant?:string;
  occurredAt:string;
  category?:{name:string;icon?:string};
  subcategory?:{name:string};
  account?:{name:string;maskedId?:string};
  splits?:Array<{id:string;label:string;amount:number;isUser:boolean;friend?:{name:string}}>;
};
type AppTab = 'home'|'transactions'|'review'|'add'|'friends'|'categories';

const money = (value:number) => new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR', maximumFractionDigits:0 }).format(value);
const dateLabel = (value:string) => new Intl.DateTimeFormat('en-IN', { day:'numeric', month:'short', year:'numeric' }).format(new Date(value));

const demoBootstrap: Bootstrap = {
  user:{name:'Namrata'},
  categories:[
    {id:'food',name:'Food',icon:'🍔',kind:'expense',monthlyLimit:80000,subcategories:[{id:'dining',name:'Dining'},{id:'delivery',name:'Delivery'}]},
    {id:'shopping',name:'Shopping',icon:'🛍️',kind:'expense',subcategories:[{id:'online',name:'Online'}]},
    {id:'travel',name:'Travel',icon:'✈️',kind:'expense',subcategories:[{id:'cab',name:'Cab'}]},
    {id:'salary',name:'Salary',icon:'💼',kind:'income',subcategories:[{id:'salary-sub',name:'Salary'}]},
  ],
  friends:[{id:'s',name:'Shashank',owed:0},{id:'o',name:'Om',owed:0},{id:'r',name:'Rahul',owed:0},{id:'p',name:'Priya',owed:0}],
  accounts:[{id:'hdfc',name:'HDFC Diners',maskedId:'•••• 4821'}],
};

const demoDashboard: Dashboard = { income:0, expenses:0, investments:0, saved:0, receivable:0, payable:0, pending:0, budget:80000, budgetUsedPercent:0 };
const demoReview: ReviewItem[] = [];
const demoTransactions: Transaction[] = [];

async function getJson<T>(path:string):Promise<T> {
  const response = await fetch(API + path);
  if (!response.ok) throw new Error('Request failed');
  return response.json();
}

function App() {
  const [tab,setTab] = useState<AppTab>('home');
  const [boot,setBoot] = useState<Bootstrap>(demoBootstrap);
  const [dashboard,setDashboard] = useState<Dashboard>(demoDashboard);
  const [review,setReview] = useState<ReviewItem[]>(demoReview);
  const [transactions,setTransactions] = useState<Transaction[]>(demoTransactions);
  const [connected,setConnected] = useState(false);

  const refresh = async () => {
    try {
      const [b,d,r,t] = await Promise.all([
        getJson<Bootstrap>('/bootstrap'),
        getJson<Dashboard>('/dashboard'),
        getJson<ReviewItem[]>('/review'),
        getJson<Transaction[]>('/transactions'),
      ]);
      setBoot(b); setDashboard(d); setReview(r); setTransactions(t); setConnected(true);
    } catch {
      setConnected(false);
    }
  };

  useEffect(() => { refresh(); }, []);

  const approve = async (id:string) => {
    try {
      const response = await fetch(API + '/review/' + id + '/approve',{method:'PATCH'});
      if (!response.ok) throw new Error('Unable to approve');
      await refresh();
    } catch {
      setConnected(false);
    }
  };

  const categoryCreated = (category:Category) => {
    setBoot(current => ({
      ...current,
      categories: [...current.categories.filter(item => item.id !== category.id), category]
        .sort((a,b) => a.name.localeCompare(b.name)),
    }));
    void refresh();
  };

  return (
    <div className="app-shell">
      <div className="blob blob-a" /><div className="blob blob-b" /><div className="blob blob-c" />
      <header className="brandbar">
        <div><div className="brand">Expense<span>Pilot</span></div><div className="tagline">Small spends. Brighter tomorrows.</div></div>
        <div className="avatar">N</div>
      </header>

      <main className="screen">
        {tab === 'home' && <Home boot={boot} dashboard={dashboard} onReview={()=>setTab('review')} onAdd={()=>setTab('add')} onTransactions={()=>setTab('transactions')} />}
        {tab === 'transactions' && <Transactions items={transactions} />}
        {tab === 'review' && <Review items={review} pending={dashboard.pending} onApprove={approve} />}
        {tab === 'add' && <AddTransaction boot={boot} onSaved={async()=>{await refresh();setTab('transactions')}} />}
        {tab === 'friends' && <Friends friends={boot.friends} receivable={dashboard.receivable} payable={dashboard.payable} />}
        {tab === 'categories' && <Categories categories={boot.categories} onCreated={categoryCreated} />}
      </main>

      <nav className="bottom-nav six-nav">
        <Nav active={tab==='home'} icon="⌂" label="Home" onClick={()=>setTab('home')} />
        <Nav active={tab==='transactions'} icon="↕" label="Transactions" onClick={()=>setTab('transactions')} />
        <Nav active={tab==='review'} icon="▤" label="Review" badge={review.length || dashboard.pending} onClick={()=>setTab('review')} />
        <button className="fab" aria-label="Add transaction" onClick={()=>setTab('add')}>＋</button>
        <Nav active={tab==='friends'} icon="♟" label="Friends" onClick={()=>setTab('friends')} />
        <Nav active={tab==='categories'} icon="◫" label="Categories" onClick={()=>setTab('categories')} />
      </nav>

      {!connected && <div className="demo-pill">Demo mode · connect API to use live data</div>}
    </div>
  );
}

function Nav({active,icon,label,badge,onClick}:{active:boolean;icon:string;label:string;badge?:number;onClick:()=>void}) {
  return <button className={'nav-item '+(active?'active':'')} onClick={onClick}><span className="nav-icon">{icon}{badge ? <b>{badge}</b>:null}</span><small>{label}</small></button>
}

function Home({boot,dashboard,onReview,onAdd,onTransactions}:{boot:Bootstrap;dashboard:Dashboard;onReview:()=>void;onAdd:()=>void;onTransactions:()=>void}) {
  return <div className="stack">
    <section className="hero">
      <div className="eyebrow">Good afternoon, {boot.user.name} ✨</div>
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
        <div><b>Monthly spending</b><span>{money(dashboard.expenses)} / {money(dashboard.budget)}</span></div>
        <div className="track"><i style={{width:dashboard.budgetUsedPercent+'%'}} /></div>
        <div className="budget-note">🎯 <b>{Math.max(0,100-dashboard.budgetUsedPercent)}% left</b> before your budget limit</div>
      </div>
    </section>

    <div className="section-title"><h2>Your categories</h2></div>
    <section className="category-row">
      {boot.categories.filter(c=>c.kind!=='income').slice(0,4).map((c,i)=><div className={'cat-card c'+i} key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><b>{c.name}</b><small>{c.subcategories.length} subcategories</small></div>)}
    </section>

    <div className="section-title"><h2>Quick actions</h2></div>
    <section className="quick-grid">
      <button className="quick-card" onClick={onReview}><span className="quick-emoji">💌</span><div><b>Review transactions</b><small>{dashboard.pending} waiting for review</small></div><i>→</i></button>
      <button className="quick-card green" onClick={onAdd}><span className="quick-emoji">👯</span><div><b>Split an expense</b><small>{money(dashboard.receivable)} owed to you</small></div><i>→</i></button>
    </section>

    <section className="friend-summary">
      <div><small>You are owed</small><b className="positive">{money(dashboard.receivable)}</b></div><span>↔</span><div><small>You owe</small><b className="negative">{money(dashboard.payable)}</b></div>
    </section>
  </div>
}

function Metric({label,value,tone}:{label:string;value:string;tone:string}) {
  return <div className={'metric '+tone}><small>{label}</small><b>{value}</b></div>
}

function Transactions({items}:{items:Transaction[]}) {
  const [filter,setFilter] = useState<'ALL'|'EXPENSE'|'INCOME'|'INVESTMENT'|'TRANSFER'>('ALL');
  const [query,setQuery] = useState('');
  const visible = useMemo(() => items.filter(item => {
    const matchesType = filter === 'ALL' || item.type === filter || (filter === 'EXPENSE' && item.type === 'FRIEND_EXPENSE');
    const haystack = [item.description,item.merchant,item.category?.name,item.subcategory?.name,item.account?.name].filter(Boolean).join(' ').toLowerCase();
    return matchesType && haystack.includes(query.trim().toLowerCase());
  }),[items,filter,query]);

  return <div className="stack">
    <section className="page-intro transactions-intro">
      <div><div className="eyebrow">Everything in one place</div><h1>Transactions</h1><p>{items.length} total records across income, expenses, investments and transfers.</p></div><span className="mini-illustration">🧾✨</span>
    </section>
    <div className="transaction-search"><span>⌕</span><input aria-label="Search transactions" placeholder="Search merchant, category or account" value={query} onChange={e=>setQuery(e.target.value)} /></div>
    <div className="filter-pills transaction-filters" role="tablist" aria-label="Transaction filters">
      {(['ALL','EXPENSE','INCOME','INVESTMENT','TRANSFER'] as const).map(value=><button key={value} role="tab" aria-selected={filter===value} className={filter===value?'selected':''} onClick={()=>setFilter(value)}>{value==='ALL'?'All':titleCase(value)}</button>)}
    </div>
    <section className="transaction-list">
      {visible.length===0 && <div className="empty">🪴<h3>No transactions found</h3><p>Try another filter or add a transaction.</p></div>}
      {visible.map(item=><article className="transaction-card" key={item.id}>
        <div className={'transaction-icon '+transactionTone(item.type)}>{transactionEmoji(item.type,item.category?.icon)}</div>
        <div className="transaction-main">
          <div className="row"><b>{item.merchant || item.description}</b><strong className={item.type==='INCOME'?'amount-in':'amount-out'}>{item.type==='INCOME'?'+':'-'}{money(Number(item.amount))}</strong></div>
          <div className="transaction-meta"><span>{dateLabel(item.occurredAt)}</span><span>•</span><span>{item.category?.name || titleCase(item.type)}</span>{item.subcategory?.name && <><span>•</span><span>{item.subcategory.name}</span></>}</div>
          <div className="transaction-bottom"><small>{item.account?.name || 'No account'}{item.account?.maskedId?' '+item.account.maskedId:''}</small><span className={'status-chip '+item.reviewStatus.toLowerCase()}>{titleCase(item.reviewStatus)}</span></div>
          {!!item.splits?.length && <div className="split-summary">👯 Split with {item.splits.filter(s=>!s.isUser).length} friend{item.splits.filter(s=>!s.isUser).length===1?'':'s'}</div>}
        </div>
      </article>)}
    </section>
  </div>
}

function Review({items,pending,onApprove}:{items:ReviewItem[];pending:number;onApprove:(id:string)=>void}) {
  const [filter,setFilter] = useState<'all'|'attention'|'duplicates'>('all');
  const needsAttention = items.filter(item => (item.importedMessage?.confidence || 'medium') !== 'high');
  const visibleItems = filter === 'all' ? items : filter === 'attention' ? needsAttention : [];
  return <div className="stack">
    <section className="page-intro"><span className="mini-illustration">💌✨</span><div><div className="eyebrow">Imported from your email</div><h1>Review Inbox <sup>{pending}</sup></h1><p>Approve the good ones and only fix what needs attention.</p></div></section>
    <div className="filter-pills" role="tablist" aria-label="Review filters">
      <button role="tab" aria-selected={filter==='all'} className={filter==='all'?'selected':''} onClick={()=>setFilter('all')}>All <b>{items.length}</b></button>
      <button role="tab" aria-selected={filter==='attention'} className={filter==='attention'?'selected':''} onClick={()=>setFilter('attention')}>Needs attention <b>{needsAttention.length}</b></button>
      <button role="tab" aria-selected={filter==='duplicates'} className={filter==='duplicates'?'selected':''} onClick={()=>setFilter('duplicates')}>Duplicates <b>0</b></button>
    </div>
    <section className="review-list">
      {visibleItems.length===0 && <div className="empty">🎉<h3>{filter==='duplicates'?'No duplicates found':'You’re all caught up'}</h3><p>{filter==='duplicates'?'No imported transactions look duplicated.':'No transactions waiting in this view.'}</p></div>}
      {visibleItems.map(item=><article className="review-card" key={item.id}><div className="merchant-logo">{merchantEmoji(item.merchant)}</div><div className="review-main"><div className="row"><b>{item.merchant||item.description}</b><strong>{money(Number(item.amount))}</strong></div><small>{item.account?.name || 'Imported transaction'}</small><div className="confidence">✦ {item.importedMessage?.confidence || 'medium'} confidence</div><div className="row"><span className="suggestion">{item.category?.name || 'Uncategorized'} › {item.subcategory?.name || 'Review'}</span><button className="approve" onClick={()=>onApprove(item.id)}>Approve</button></div></div></article>)}
    </section>
  </div>
}

function AddTransaction({boot,onSaved}:{boot:Bootstrap;onSaved:()=>void|Promise<void>}) {
  type TxType = 'EXPENSE'|'INCOME'|'TRANSFER'|'INVESTMENT';
  const [type,setType]=useState<TxType>('EXPENSE');
  const [amount,setAmount]=useState('');
  const [description,setDescription]=useState('');
  const relevantCategories = boot.categories.filter(c => type === 'INCOME' ? c.kind === 'income' || c.name === 'Salary' : c.kind !== 'income');
  const [categoryId,setCategoryId]=useState(relevantCategories[0]?.id || boot.categories[0]?.id || '');
  const category=boot.categories.find(c=>c.id===categoryId);
  const [subcategoryId,setSubcategoryId]=useState('');
  const [split,setSplit]=useState(false);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const perPerson=Math.round((Number(amount)||0)/3);

  useEffect(()=>{
    const available = boot.categories.filter(c => type === 'INCOME' ? c.kind === 'income' || c.name === 'Salary' : c.kind !== 'income');
    if (!available.some(c => c.id === categoryId)) setCategoryId(available[0]?.id || boot.categories[0]?.id || '');
    if (type !== 'EXPENSE') setSplit(false);
  },[type,boot.categories,categoryId]);
  useEffect(()=>{ setSubcategoryId(category?.subcategories[0]?.id||''); },[categoryId]);

  const submit=async(e:FormEvent)=>{
    e.preventDefault(); setError('');
    if(!Number(amount) || Number(amount)<=0){setError('Enter a valid amount.');return;}
    if(!description.trim()){setError('Add a description.');return;}
    const payload:any={amount:Number(amount),description:description.trim(),categoryId:categoryId||null,subcategoryId:subcategoryId||null,accountId:boot.accounts[0]?.id,type};
    if(type==='EXPENSE' && split) payload.split=[{label:'Me',amount:perPerson,isUser:true},...boot.friends.slice(0,2).map(f=>({label:f.name,amount:perPerson,friendId:f.id,isUser:false}))];
    setSaving(true);
    try {
      const response = await fetch(API+'/transactions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      if (!response.ok) throw new Error('Unable to save transaction');
      await onSaved();
    } catch { setError('Could not save this transaction. Check that the API is running and try again.'); }
    finally { setSaving(false); }
  };

  const title = type === 'EXPENSE' ? 'Add expense' : type === 'INCOME' ? 'Add income' : type === 'TRANSFER' ? 'Add transfer' : 'Add investment';
  return <form className="stack" onSubmit={submit}>
    <section className="page-intro compact"><div><div className="eyebrow">New transaction</div><h1>{title}</h1></div><span className="mini-illustration">🧾🌸</span></section>
    <div className="type-tabs" role="tablist" aria-label="Transaction type">{([['EXPENSE','Expense'],['INCOME','Income'],['TRANSFER','Transfer'],['INVESTMENT','Investment']] as [TxType,string][]).map(([value,label])=><button key={value} role="tab" aria-selected={type===value} type="button" className={type===value?'active':''} onClick={()=>setType(value)}>{label}</button>)}</div>
    <section className="form-card">
      <label>Amount<div className="money-input"><span>₹</span><input aria-label="Amount" value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal" placeholder="0"/></div></label>
      <label>Description<input aria-label="Description" value={description} onChange={e=>setDescription(e.target.value)} placeholder="e.g. Dinner at Toit" /></label>
      <div className="two-col"><label>Category<select aria-label="Category" value={categoryId} onChange={e=>setCategoryId(e.target.value)}>{relevantCategories.map(c=><option value={c.id} key={c.id}>{c.icon} {c.name}</option>)}</select></label><label>Subcategory<select aria-label="Subcategory" value={subcategoryId} onChange={e=>setSubcategoryId(e.target.value)}>{category?.subcategories.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label></div>
      <label>Payment account<select aria-label="Payment account">{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name} {a.maskedId}</option>)}</select></label>
      {error && <div className="form-error" role="alert">{error}</div>}
    </section>
    {type==='EXPENSE' && <section className="split-card"><div className="section-head"><div><small>Shared expense</small><h2>Split with friends</h2></div><label className="switch"><input aria-label="Split with friends" type="checkbox" checked={split} onChange={e=>setSplit(e.target.checked)}/><i/></label></div>{split && <><div className="split-methods"><button type="button" className="active">Split equally</button><button type="button" disabled title="Coming soon">By amount</button><button type="button" disabled title="Coming soon">By %</button></div><SplitPerson name="Me (You)" amount={perPerson} note="Your share"/>{boot.friends.slice(0,2).map(f=><SplitPerson key={f.id} name={f.name} amount={perPerson} note="They owe you"/>)}</>}</section>}
    <div className="save-bar"><div><small>Total</small><b>{money(Number(amount)||0)}</b></div><button className="save-button" disabled={saving} type="submit">{saving?'Saving…':'Save transaction'}</button></div>
  </form>
}

function SplitPerson({name,amount,note}:{name:string;amount:number;note:string}) { return <div className="split-person"><div className="person-avatar">{name[0]}</div><div><b>{name}</b><small>{note}</small></div><strong>{money(amount)}</strong></div> }

function Friends({friends,receivable,payable}:{friends:Friend[];receivable:number;payable:number}) {
  return <div className="stack"><section className="friends-hero"><div><div className="eyebrow">Good friends share expenses</div><h1>Friends</h1><p>Keep the fun. Lose the awkward math.</p></div><div className="friends-art">👯‍♀️🥂</div></section><div className="balance-grid"><Metric label="You are owed" value={money(receivable)} tone="mint"/><Metric label="You owe" value={money(payable)} tone="pink"/></div><section className="friend-list">{friends.map((f,i)=><article key={f.id}><div className={'person-avatar shade'+i}>{f.name[0]}</div><div><b>{f.name}</b><small>You are owed <span>{money(Number(f.owed ?? 0))}</span></small></div><button disabled title="Coming soon">Settle up</button></article>)}</section><section className="quote-card">“Money conversations should feel simple, not stressful.” <span>🌷</span></section></div>
}

function Categories({categories,onCreated}:{categories:Category[];onCreated:(category:Category)=>void|Promise<void>}) {
  const [name,setName]=useState('');
  const [limit,setLimit]=useState('');
  const [open,setOpen]=useState(false);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);

  const create=async(e:FormEvent)=>{
    e.preventDefault();
    setError('');
    if(!name.trim()){setError('Enter a category name.');return;}
    setSaving(true);
    try{
      const response=await fetch(API+'/categories',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:name.trim(),monthlyLimit:limit||null,icon:'✨',kind:'expense'})});
      if(!response.ok){
        const message = await response.text().catch(()=> '');
        throw new Error(message || 'Could not create category');
      }
      const created = await response.json() as Category;
      await onCreated(created);
      setName('');
      setLimit('');
      setOpen(false);
    }catch(error){
      const text = error instanceof Error ? error.message : '';
      setError(text.includes('Unique constraint') || text.includes('P2002') ? 'A category with this name already exists.' : 'Could not create category. Please try again.');
    }finally{
      setSaving(false);
    }
  };

  return <div className="stack"><section className="page-intro compact"><div><div className="eyebrow">Make it yours</div><h1>Categories</h1><p>Create the structure that actually matches your life.</p></div><span className="mini-illustration">🌈</span></section><button className="primary-wide" onClick={()=>setOpen(!open)}>＋ Add category</button>{open && <form className="form-card category-form" onSubmit={create}><label>Name<input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Family"/></label><label>Monthly limit<input value={limit} onChange={e=>setLimit(e.target.value)} placeholder="Optional"/></label>{error&&<div className="form-error" role="alert">{error}</div>}<button className="save-button" disabled={saving}>{saving?'Creating…':'Create category'}</button></form>}<section className="category-list">{categories.map(c=><article key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><div><b>{c.name}</b><small>{c.subcategories.length} subcategories {c.monthlyLimit ? '· '+money(Number(c.monthlyLimit))+' limit':''}</small></div><span>›</span></article>)}</section></div>
}

function titleCase(value:string){ return value.toLowerCase().replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase()); }
function transactionTone(type:string){ if(type==='INCOME'||type==='REFUND')return 'tx-green'; if(type==='INVESTMENT')return 'tx-purple'; if(type==='TRANSFER')return 'tx-blue'; return 'tx-pink'; }
function transactionEmoji(type:string,icon?:string){ if(icon)return icon; if(type==='INCOME')return '💰'; if(type==='INVESTMENT')return '📈'; if(type==='TRANSFER')return '↔️'; if(type==='REFUND')return '↩️'; return '💳'; }
function merchantEmoji(name?:string){ const n=(name||'').toLowerCase(); if(n.includes('swiggy')||n.includes('zomato'))return '🍜'; if(n.includes('amazon'))return '📦'; if(n.includes('uber'))return '🚕'; return '💳'; }

export default App;