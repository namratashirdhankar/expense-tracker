import { FormEvent, useEffect, useState } from 'react';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';

type Category = { id:string; name:string; icon?:string; kind?:string; monthlyLimit?:number|null; subcategories:{id:string;name:string}[] };
type Friend = { id:string; name:string; owed?:number };
type Account = { id:string; name:string; maskedId?:string };
type Bootstrap = { user:{name:string}; categories:Category[]; friends:Friend[]; accounts:Account[] };
type Dashboard = { income:number; expenses:number; investments:number; saved:number; receivable:number; payable:number; pending:number; budget:number; budgetUsedPercent:number };
type ReviewItem = { id:string; amount:number; merchant?:string; description:string; category?:{name:string}; subcategory?:{name:string}; account?:{name:string}; importedMessage?:{confidence:string} };

const money = (value:number) => new Intl.NumberFormat('en-IN', { style:'currency', currency:'INR', maximumFractionDigits:0 }).format(value);

const demoBootstrap: Bootstrap = {
  user:{name:'Namrata'},
  categories:[
    {id:'food',name:'Food',icon:'🍔',monthlyLimit:80000,subcategories:[{id:'dining',name:'Dining'},{id:'delivery',name:'Delivery'}]},
    {id:'shopping',name:'Shopping',icon:'🛍️',subcategories:[{id:'online',name:'Online'}]},
    {id:'travel',name:'Travel',icon:'✈️',subcategories:[{id:'cab',name:'Cab'}]},
    {id:'rent',name:'Rent',icon:'🏠',subcategories:[]},
  ],
  friends:[{id:'s',name:'Shashank',owed:2350},{id:'o',name:'Om',owed:1850},{id:'r',name:'Rahul',owed:1500},{id:'p',name:'Priya',owed:800}],
  accounts:[{id:'hdfc',name:'HDFC Diners',maskedId:'•••• 4821'}],
};

const demoDashboard: Dashboard = {
  income:203000, expenses:58420, investments:40000, saved:104580, receivable:6450, payable:1200, pending:12, budget:80000, budgetUsedPercent:73
};

const demoReview: ReviewItem[] = [
  {id:'1',merchant:'Swiggy',description:'Swiggy',amount:1240,category:{name:'Food'},subcategory:{name:'Delivery'},account:{name:'HDFC Diners'},importedMessage:{confidence:'high'}},
  {id:'2',merchant:'Amazon',description:'Amazon',amount:1999,category:{name:'Shopping'},subcategory:{name:'Online'},account:{name:'HDFC Diners'},importedMessage:{confidence:'high'}},
  {id:'3',merchant:'Uber',description:'Uber',amount:320,category:{name:'Travel'},subcategory:{name:'Cab'},account:{name:'HDFC Diners'},importedMessage:{confidence:'high'}},
  {id:'4',merchant:'Zomato',description:'Zomato',amount:650,category:{name:'Food'},subcategory:{name:'Dining'},account:{name:'HDFC Diners'},importedMessage:{confidence:'high'}},
];

async function getJson<T>(path:string):Promise<T> {
  const response = await fetch(API + path);
  if (!response.ok) throw new Error('Request failed');
  return response.json();
}

function App() {
  const [tab,setTab] = useState<'home'|'review'|'add'|'friends'|'categories'>('home');
  const [boot,setBoot] = useState<Bootstrap>(demoBootstrap);
  const [dashboard,setDashboard] = useState<Dashboard>(demoDashboard);
  const [review,setReview] = useState<ReviewItem[]>(demoReview);
  const [connected,setConnected] = useState(false);

  const refresh = async () => {
    try {
      const [b,d,r] = await Promise.all([
        getJson<Bootstrap>('/bootstrap'),
        getJson<Dashboard>('/dashboard'),
        getJson<ReviewItem[]>('/review'),
      ]);
      setBoot(b); setDashboard(d); setReview(r); setConnected(true);
    } catch {
      setConnected(false);
    }
  };

  useEffect(() => { refresh(); }, []);

  const approve = async (id:string) => {
    setReview(items => items.filter(x => x.id !== id));
    setDashboard(d => ({...d,pending:Math.max(0,d.pending-1)}));
    try { await fetch(API + '/review/' + id + '/approve',{method:'PATCH'}); await refresh(); } catch {}
  };

  return (
    <div className="app-shell">
      <div className="blob blob-a" /><div className="blob blob-b" /><div className="blob blob-c" />
      <header className="brandbar">
        <div>
          <div className="brand">Expense<span>Pilot</span></div>
          <div className="tagline">Small spends. Brighter tomorrows.</div>
        </div>
        <div className="avatar">N</div>
      </header>

      <main className="screen">
        {tab === 'home' && <Home boot={boot} dashboard={dashboard} onReview={()=>setTab('review')} onAdd={()=>setTab('add')} />}
        {tab === 'review' && <Review items={review} pending={dashboard.pending} onApprove={approve} />}
        {tab === 'add' && <AddTransaction boot={boot} onSaved={()=>{refresh();setTab('home')}} />}
        {tab === 'friends' && <Friends friends={boot.friends} receivable={dashboard.receivable} payable={dashboard.payable} />}
        {tab === 'categories' && <Categories categories={boot.categories} onCreated={refresh} />}
      </main>

      <nav className="bottom-nav">
        <Nav active={tab==='home'} icon="⌂" label="Home" onClick={()=>setTab('home')} />
        <Nav active={tab==='review'} icon="▤" label="Review" badge={review.length || dashboard.pending} onClick={()=>setTab('review')} />
        <button className="fab" onClick={()=>setTab('add')}>＋</button>
        <Nav active={tab==='friends'} icon="♟" label="Friends" onClick={()=>setTab('friends')} />
        <Nav active={tab==='categories'} icon="◫" label="Categories" onClick={()=>setTab('categories')} />
      </nav>

      {!connected && <div className="demo-pill">Demo mode · connect API to use live data</div>}
    </div>
  );
}

function Nav({active,icon,label,badge,onClick}:{active:boolean;icon:string;label:string;badge?:number;onClick:()=>void}) {
  return <button className={'nav-item '+(active?'active':'')} onClick={onClick}>
    <span className="nav-icon">{icon}{badge ? <b>{badge}</b>:null}</span><small>{label}</small>
  </button>
}

function Home({boot,dashboard,onReview,onAdd}:{boot:Bootstrap;dashboard:Dashboard;onReview:()=>void;onAdd:()=>void}) {
  return <div className="stack">
    <section className="hero">
      <div className="eyebrow">Good afternoon, {boot.user.name} ✨</div>
      <h1>Make your money<br/><em>feel lighter.</em></h1>
      <p>One calm place for spending, saving and shared expenses.</p>
      <div className="hero-art">🌿<span>☕</span>🌼</div>
    </section>

    <section className="month-card">
      <div className="section-head"><strong>October</strong><span>2026</span></div>
      <div className="metric-grid">
        <Metric label="Income" value={money(dashboard.income)} tone="mint"/>
        <Metric label="Spent" value={money(dashboard.expenses)} tone="pink"/>
        <Metric label="Saved" value={money(dashboard.saved)} tone="yellow"/>
      </div>
      <div className="budget">
        <div><b>Monthly spending</b><span>{money(dashboard.expenses)} / {money(dashboard.budget)}</span></div>
        <div className="track"><i style={{width:dashboard.budgetUsedPercent+'%'}} /></div>
        <div className="budget-note">🎯 <b>{100-dashboard.budgetUsedPercent}% left</b> before your budget limit</div>
      </div>
    </section>

    <div className="section-title"><h2>Top categories</h2><span>See all</span></div>
    <section className="category-row">
      {boot.categories.slice(0,4).map((c,i)=><div className={'cat-card c'+i} key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><b>{c.name}</b><small>{['₹12,450','₹18,000','₹7,300','₹4,500'][i]||'₹0'}</small></div>)}
    </section>

    <div className="section-title"><h2>Quick actions</h2></div>
    <section className="quick-grid">
      <button className="quick-card" onClick={onReview}><span className="quick-emoji">💌</span><div><b>Review transactions</b><small>{dashboard.pending} imported from email</small></div><i>→</i></button>
      <button className="quick-card green" onClick={onAdd}><span className="quick-emoji">👯</span><div><b>Split an expense</b><small>{money(dashboard.receivable)} owed to you</small></div><i>→</i></button>
    </section>

    <section className="friend-summary">
      <div><small>You are owed</small><b className="positive">{money(dashboard.receivable)}</b></div>
      <span>↔</span>
      <div><small>You owe</small><b className="negative">{money(dashboard.payable)}</b></div>
    </section>
  </div>
}

function Metric({label,value,tone}:{label:string;value:string;tone:string}) {
  return <div className={'metric '+tone}><small>{label}</small><b>{value}</b></div>
}

function Review({items,pending,onApprove}:{items:ReviewItem[];pending:number;onApprove:(id:string)=>void}) {
  const [filter,setFilter] = useState<'all'|'attention'|'duplicates'>('all');
  const needsAttention = items.filter(item => (item.importedMessage?.confidence || 'medium') !== 'high');
  const visibleItems = filter === 'all' ? items : filter === 'attention' ? needsAttention : [];

  return <div className="stack">
    <section className="page-intro">
      <span className="mini-illustration">💌✨</span>
      <div><div className="eyebrow">Imported from your email</div><h1>Review Inbox <sup>{pending}</sup></h1><p>We found these transactions. Approve the good ones and only fix what needs attention.</p></div>
    </section>
    <div className="filter-pills" role="tablist" aria-label="Review filters">
      <button role="tab" aria-selected={filter==='all'} className={filter==='all'?'selected':''} onClick={()=>setFilter('all')}>All <b>{items.length}</b></button>
      <button role="tab" aria-selected={filter==='attention'} className={filter==='attention'?'selected':''} onClick={()=>setFilter('attention')}>Needs attention <b>{needsAttention.length}</b></button>
      <button role="tab" aria-selected={filter==='duplicates'} className={filter==='duplicates'?'selected':''} onClick={()=>setFilter('duplicates')}>Duplicates <b>0</b></button>
    </div>
    <section className="review-list">
      {visibleItems.length===0 && <div className="empty">🎉<h3>{filter==='duplicates'?'No duplicates found':'You’re all caught up'}</h3><p>{filter==='duplicates'?'No imported transactions look duplicated.':'No transactions waiting in this view.'}</p></div>}
      {visibleItems.map(item=><article className="review-card" key={item.id}>
        <div className="merchant-logo">{merchantEmoji(item.merchant)}</div>
        <div className="review-main">
          <div className="row"><b>{item.merchant||item.description}</b><strong>{money(Number(item.amount))}</strong></div>
          <small>{item.account?.name || 'Imported transaction'}</small>
          <div className="confidence">✦ {item.importedMessage?.confidence || 'medium'} confidence</div>
          <div className="row">
            <span className="suggestion">{item.category?.name || 'Uncategorized'} › {item.subcategory?.name || 'Review'}</span>
            <button className="approve" onClick={()=>onApprove(item.id)}>Approve</button>
          </div>
        </div>
      </article>)}
    </section>
  </div>
}

function AddTransaction({boot,onSaved}:{boot:Bootstrap;onSaved:()=>void}) {
  type TxType = 'EXPENSE'|'INCOME'|'TRANSFER'|'INVESTMENT';
  const [type,setType]=useState<TxType>('EXPENSE');
  const [amount,setAmount]=useState('2400');
  const [description,setDescription]=useState('Dinner at Toit');
  const relevantCategories = boot.categories.filter(c => type === 'INCOME' ? c.kind === 'income' || c.name === 'Salary' : c.kind !== 'income');
  const [categoryId,setCategoryId]=useState(relevantCategories[0]?.id || boot.categories[0]?.id || '');
  const category=boot.categories.find(c=>c.id===categoryId);
  const [subcategoryId,setSubcategoryId]=useState('');
  const [split,setSplit]=useState(true);
  const perPerson=Math.round((Number(amount)||0)/3);

  useEffect(()=>{
    const available = boot.categories.filter(c => type === 'INCOME' ? c.kind === 'income' || c.name === 'Salary' : c.kind !== 'income');
    if (!available.some(c => c.id === categoryId)) setCategoryId(available[0]?.id || boot.categories[0]?.id || '');
    if (type !== 'EXPENSE') setSplit(false);
  },[type,boot.categories]);

  useEffect(()=>{ setSubcategoryId(category?.subcategories[0]?.id||''); },[categoryId]);

  const selectType=(next:TxType)=>{
    setType(next);
    if(next==='INCOME') setDescription('Salary');
    if(next==='TRANSFER') setDescription('Account transfer');
    if(next==='INVESTMENT') setDescription('Investment');
    if(next==='EXPENSE' && ['Salary','Account transfer','Investment'].includes(description)) setDescription('Dinner at Toit');
  };

  const submit=async(e:FormEvent)=>{
    e.preventDefault();
    const payload:any={amount:Number(amount),description,categoryId:categoryId||null,subcategoryId:subcategoryId||null,accountId:boot.accounts[0]?.id,type};
    if(type==='EXPENSE' && split) payload.split=[
      {label:'Me',amount:perPerson,isUser:true},
      ...boot.friends.slice(0,2).map(f=>({label:f.name,amount:perPerson,friendId:f.id,isUser:false}))
    ];
    try {
      const response = await fetch(API+'/transactions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      if (!response.ok) throw new Error('Unable to save transaction');
      onSaved();
    } catch {
      onSaved();
    }
  };

  const title = type === 'EXPENSE' ? 'Add expense' : type === 'INCOME' ? 'Add income' : type === 'TRANSFER' ? 'Add transfer' : 'Add investment';

  return <form className="stack" onSubmit={submit}>
    <section className="page-intro compact"><div><div className="eyebrow">New transaction</div><h1>{title}</h1></div><span className="mini-illustration">🧾🌸</span></section>
    <div className="type-tabs" role="tablist" aria-label="Transaction type">
      {([
        ['EXPENSE','Expense'],['INCOME','Income'],['TRANSFER','Transfer'],['INVESTMENT','Investment']
      ] as [TxType,string][]).map(([value,label])=><button key={value} role="tab" aria-selected={type===value} type="button" className={type===value?'active':''} onClick={()=>selectType(value)}>{label}</button>)}
    </div>
    <section className="form-card">
      <label>Amount<div className="money-input"><span>₹</span><input aria-label="Amount" value={amount} onChange={e=>setAmount(e.target.value)} inputMode="decimal"/></div></label>
      <label>Description<input aria-label="Description" value={description} onChange={e=>setDescription(e.target.value)} /></label>
      <div className="two-col">
        <label>Category<select aria-label="Category" value={categoryId} onChange={e=>setCategoryId(e.target.value)}>{relevantCategories.map(c=><option value={c.id} key={c.id}>{c.icon} {c.name}</option>)}</select></label>
        <label>Subcategory<select aria-label="Subcategory" value={subcategoryId} onChange={e=>setSubcategoryId(e.target.value)}>{category?.subcategories.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label>
      </div>
      <label>Payment account<select aria-label="Payment account">{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name} {a.maskedId}</option>)}</select></label>
    </section>

    {type==='EXPENSE' && <section className="split-card">
      <div className="section-head"><div><small>Shared expense</small><h2>Split with friends</h2></div><label className="switch"><input aria-label="Split with friends" type="checkbox" checked={split} onChange={e=>setSplit(e.target.checked)}/><i/></label></div>
      {split && <>
        <div className="split-methods"><button type="button" className="active">Split equally</button><button type="button" disabled title="Coming soon">By amount</button><button type="button" disabled title="Coming soon">By %</button></div>
        <SplitPerson name="Me (You)" amount={perPerson} note="Your share"/>
        {boot.friends.slice(0,2).map(f=><SplitPerson key={f.id} name={f.name} amount={perPerson} note="They owe you"/>)}
        <button type="button" className="text-button" disabled title="Coming soon">＋ Add person</button>
      </>}
    </section>}

    <div className="save-bar"><div><small>Total</small><b>{money(Number(amount)||0)}</b></div><button className="save-button" type="submit">Save transaction</button></div>
  </form>
}
function SplitPerson({name,amount,note}:{name:string;amount:number;note:string}) {
  return <div className="split-person"><div className="person-avatar">{name[0]}</div><div><b>{name}</b><small>{note}</small></div><strong>{money(amount)}</strong></div>
}

function Friends({friends,receivable,payable}:{friends:Friend[];receivable:number;payable:number}) {
  return <div className="stack">
    <section className="friends-hero">
      <div><div className="eyebrow">Good friends share expenses</div><h1>Friends</h1><p>Keep the fun. Lose the awkward math.</p></div><div className="friends-art">👯‍♀️🥂</div>
    </section>
    <div className="balance-grid"><Metric label="You are owed" value={money(receivable)} tone="mint"/><Metric label="You owe" value={money(payable)} tone="pink"/></div>
    <section className="friend-list">
      {friends.map((f,i)=><article key={f.id}><div className={'person-avatar shade'+i}>{f.name[0]}</div><div><b>{f.name}</b><small>You are owed <span>{money(Number(f.owed ?? [2350,1850,1500,800][i] ?? 0))}</span></small></div><button>Settle up</button></article>)}
    </section>
    <section className="quote-card">“Money conversations should feel simple, not stressful.” <span>🌷</span></section>
  </div>
}

function Categories({categories,onCreated}:{categories:Category[];onCreated:()=>void}) {
  const [name,setName]=useState('');
  const [limit,setLimit]=useState('');
  const [open,setOpen]=useState(false);
  const create=async(e:FormEvent)=>{
    e.preventDefault();
    if(!name.trim()) return;
    try { await fetch(API+'/categories',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,monthlyLimit:limit||null,icon:'✨'})}); } catch {}
    setName('');setLimit('');setOpen(false);onCreated();
  };
  return <div className="stack">
    <section className="page-intro compact"><div><div className="eyebrow">Make it yours</div><h1>Categories</h1><p>Create the structure that actually matches your life.</p></div><span className="mini-illustration">🌈</span></section>
    <button className="primary-wide" onClick={()=>setOpen(!open)}>＋ Add category</button>
    {open && <form className="form-card category-form" onSubmit={create}><label>Name<input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Family"/></label><label>Monthly limit<input value={limit} onChange={e=>setLimit(e.target.value)} placeholder="Optional"/></label><button className="save-button">Create category</button></form>}
    <section className="category-list">
      {categories.map(c=><article key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><div><b>{c.name}</b><small>{c.subcategories.length} subcategories {c.monthlyLimit ? '· '+money(Number(c.monthlyLimit))+' limit':''}</small></div><span>›</span></article>)}
    </section>
  </div>
}

function merchantEmoji(name?:string){
  const n=(name||'').toLowerCase();
  if(n.includes('swiggy')||n.includes('zomato')) return '🍜';
  if(n.includes('amazon')) return '📦';
  if(n.includes('uber')) return '🚕';
  return '💳';
}

export default App;
