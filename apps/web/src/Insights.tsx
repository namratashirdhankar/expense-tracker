// Insights screen (cash flow, savings rate, category month-over-month, top merchants, recurring payments)
// and the budget alert UI (Home banner + "crossed a threshold" toast). All numbers are computed by the Worker.
import { useCallback, useEffect, useId, useState } from 'react';
import { dateLabel, jsonInit, money, requestJson } from './lib';
import { ActionToast, SkeletonLines } from './UserFeatures';
import './insights.css';

// ---------------------------------------------------------------------------------------------------------------
// Types (mirror apps/worker/src/analytics.ts, recurring.ts, budget-alerts.ts)

export type MonthFlow = { month:string; income:number; expense:number; investments:number; net:number; savingsRate:number|null };
export type CategoryChange = { categoryId:string|null; name:string; icon:string|null; current:number; previous:number; change:number; changePercent:number|null };
export type TopMerchant = { merchantKey:string; name:string; total:number; count:number };
export type InsightsData = {
  month:string; months:number; activeMonths:number; hasEnoughData:boolean;
  totals:{income:number;expense:number;net:number;savingsRate:number|null};
  thisMonth:MonthFlow; cashFlow:MonthFlow[]; categories:CategoryChange[]; topMerchants:TopMerchant[];
};
export type RecurringItem = {
  merchantKey:string; merchantName:string; kind:'subscription'|'emi'|'bill'; frequency:'weekly'|'monthly'|'yearly';
  amount:number; averageAmount:number; occurrences:number; firstPaidAt:string; lastPaidAt:string; nextExpectedAt:string;
  status:'active'|'overdue'; category:string|null; priceIncrease:{from:number;to:number;percent:number;at:string}|null;
};
export type RecurringData = { items:RecurringItem[]; upcoming:RecurringItem[]; priceIncreases:RecurringItem[]; monthlyTotal:number; upcomingTotal:number; dismissed:{merchantKey:string;merchantName:string;dismissedAt:string}[] };
export type BudgetAlert = { scope:'category'|'overall'; categoryId:string|null; name:string; spent:number; limit:number; percent:number; level:80|100; message:string };
export type BudgetAlerts = { month:string; monthlyLimit:{limit:number;spent:number;percent:number;remaining:number}|null; alerts:BudgetAlert[]; crossed:BudgetAlert[] };

// ---------------------------------------------------------------------------------------------------------------
// Formatting helpers

const monthShort = new Intl.DateTimeFormat('en-IN', { month:'short', timeZone:'UTC' });
const monthLong = new Intl.DateTimeFormat('en-IN', { month:'long', year:'numeric', timeZone:'UTC' });
const monthDate = (month:string) => new Date(`${month}-01T00:00:00Z`);
export const monthLabel = (month:string, long = false) => (long ? monthLong : monthShort).format(monthDate(month));
/** Compact axis labels: ₹1.2L, ₹45K, ₹900 (Indian units). */
export const compactMoney = (value:number) => {
  const abs = Math.abs(value);
  const sign = value < 0 ? '−' : '';
  if (abs >= 1e7) return `${sign}₹${trim(abs / 1e7)}Cr`;
  if (abs >= 1e5) return `${sign}₹${trim(abs / 1e5)}L`;
  if (abs >= 1e3) return `${sign}₹${trim(abs / 1e3)}K`;
  return `${sign}₹${Math.round(abs)}`;
};
const trim = (n:number) => (Math.round(n * 10) / 10).toString();
const pct = (value:number|null) => value == null ? '—' : `${value}%`;
const FREQUENCY:Record<RecurringItem['frequency'],string> = { weekly:'week', monthly:'month', yearly:'year' };
const KIND:Record<RecurringItem['kind'],string> = { subscription:'Subscription', emi:'EMI', bill:'Bill' };

// ---------------------------------------------------------------------------------------------------------------
// Insights screen

export default function Insights({onBack,refreshKey}:{onBack:()=>void;refreshKey?:unknown}){
  const [months,setMonths]=useState<6|12>(6);
  const [data,setData]=useState<InsightsData|null>(null);
  const [error,setError]=useState('');
  const [reload,setReload]=useState(0);
  useEffect(()=>{let active=true;setError('');requestJson<InsightsData>(`/insights?months=${months}`).then(result=>{if(active)setData(result);}).catch(cause=>{if(active){setError(cause instanceof Error?cause.message:'Could not load insights.');}});return()=>{active=false;};},[months,refreshKey,reload]);
  const loading=!data||data.months!==months;

  return <div className="stack insights">
    <section className="page-intro insights-intro"><div><div className="eyebrow">Where your money goes</div><h1>Insights</h1><p>Trends from your approved transactions. Pending items in Review aren't counted yet.</p></div><span className="mini-illustration" aria-hidden="true">📊🌱</span></section>
    <div className="insights-toolbar">
      <button type="button" className="link-button" onClick={onBack}>← Home</button>
      <div className="segmented" role="group" aria-label="Time range">
        {([6,12] as const).map(value=><button key={value} type="button" aria-pressed={months===value} className={months===value?'selected':''} onClick={()=>setMonths(value)}>{value} months</button>)}
      </div>
    </div>
    {error&&<div className="form-error" role="alert">{error} <button type="button" className="link-button" onClick={()=>setReload(v=>v+1)}>Try again</button></div>}
    {loading&&!error?<InsightsSkeleton/>:data&&!error&&<>
      <SummaryTiles data={data}/>
      {!data.hasEnoughData&&<div className="insights-empty" role="note"><span aria-hidden="true">🌱</span><div><b>Not enough data yet</b><p>Add a few months of transactions to see trends. Charts fill in as you add income and expenses.</p></div></div>}
      <CashFlowCard data={data}/>
      <CategoryChangesCard data={data}/>
      <TopMerchantsCard data={data}/>
    </>}
    <RecurringSection refreshKey={refreshKey}/>
  </div>;
}

function InsightsSkeleton(){
  return <div className="insights-skeleton" role="status" aria-label="Loading insights" aria-busy="true">
    <div className="insight-tiles" aria-hidden="true">{[0,1,2].map(i=><div key={i} className="insight-tile"><span className="skeleton-line short"/><span className="skeleton-line"/></div>)}</div>
    <div className="skeleton-card" aria-hidden="true"><span className="skeleton-line wide"/><span className="skeleton-chart"/></div>
  </div>;
}

function SummaryTiles({data}:{data:InsightsData}){
  const m=data.thisMonth;
  return <section className="insight-tiles" aria-label="Summary">
    <div className="insight-tile"><small>Savings rate · {monthLabel(m.month)}</small><b>{pct(m.savingsRate)}</b><span>{m.savingsRate==null?'No income recorded this month':`${money(m.net)} kept of ${money(m.income)}`}</span></div>
    <div className="insight-tile"><small>Savings rate · {data.months} months</small><b>{pct(data.totals.savingsRate)}</b><span>{data.totals.savingsRate==null?'No income in this period':`${money(data.totals.net)} kept`}</span></div>
    <div className="insight-tile"><small>Spent · {data.months} months</small><b>{money(data.totals.expense)}</b><span>Income {money(data.totals.income)}</span></div>
  </section>;
}

const INCOME_COLOR='#1f8a68'; const EXPENSE_COLOR='#e8833a';

/** Income vs expense per month: grouped bars (one y axis), legend, focusable months with a detail line, table view. */
export function CashFlowCard({data}:{data:InsightsData}){
  const titleId=useId(); const descId=useId();
  const flow=data.cashFlow;
  const [active,setActive]=useState<number|null>(null);
  const max=Math.max(1,...flow.flatMap(m=>[m.income,m.expense]));
  const niceMax=niceCeil(max);
  const W=320,H=170,top=10,bottom=24,left=38,right=4; const plotH=H-top-bottom; const plotW=W-left-right;
  const slot=plotW/flow.length; const barW=Math.max(4,Math.min(14,slot/2-3));
  const y=(v:number)=>top+plotH-(v/niceMax)*plotH;
  const ticks=[0,niceMax/2,niceMax];
  const shown=active==null?flow.length-1:active; const detail=flow[shown];
  const hasData=flow.some(m=>m.income>0||m.expense>0);
  return <section className="insight-card" aria-labelledby={titleId}>
    <div className="section-head"><div><small>Last {data.months} months</small><h2 id={titleId}>Cash flow</h2></div>
      <ul className="chart-legend" aria-label="Legend"><li><i style={{background:INCOME_COLOR}}/>Income</li><li><i style={{background:EXPENSE_COLOR}}/>Spent</li></ul></div>
    {!hasData?<p className="muted insight-none">Not enough data yet — add a few months of transactions.</p>:<>
      <p id={descId} className="chart-summary">{cashFlowSummary(flow)}</p>
      {/* role=group (not img): its month bars are focusable controls, which an img would hide. Axis decorations are aria-hidden. */}
      <svg className="cashflow-chart" viewBox={`0 0 ${W} ${H}`} role="group" aria-labelledby={`${titleId} ${descId}`} onMouseLeave={()=>setActive(null)}>
        {ticks.map(t=><g key={t} className="grid" aria-hidden="true"><line x1={left} x2={W-right} y1={y(t)} y2={y(t)}/><text x={left-4} y={y(t)+3} textAnchor="end">{compactMoney(t)}</text></g>)}
        {flow.map((m,i)=>{const cx=left+slot*i+slot/2;const sel=shown===i;return <g key={m.month} className={'month'+(sel?' selected':'')} tabIndex={0} role="button" aria-pressed={sel} aria-label={`${monthLabel(m.month,true)}: income ${money(m.income)}, spent ${money(m.expense)}`} onMouseEnter={()=>setActive(i)} onFocus={()=>setActive(i)} onClick={()=>setActive(i)}>
          <rect className="hit" x={cx-slot/2} y={top} width={slot} height={plotH+bottom}/>
          <Bar x={cx-barW-1} w={barW} y={y(m.income)} base={top+plotH} fill={INCOME_COLOR}/>
          <Bar x={cx+1} w={barW} y={y(m.expense)} base={top+plotH} fill={EXPENSE_COLOR}/>
          <text className="axis" x={cx} y={H-8} textAnchor="middle" aria-hidden="true">{monthLabel(m.month)}</text>
        </g>;})}
      </svg>
      <p className="chart-detail" aria-live="polite"><b>{monthLabel(detail.month,true)}</b> · Income {money(detail.income)} · Spent {money(detail.expense)} · Invested {money(detail.investments)} · {detail.net>=0?'Saved':'Overspent'} {money(Math.abs(detail.net))}{detail.savingsRate!=null?` (${detail.savingsRate}%)`:''}</p>
      <details className="chart-table"><summary>Show as table</summary>
        <div className="table-scroll"><table><caption className="sr-only">Income and spending by month</caption><thead><tr><th scope="col">Month</th><th scope="col">Income</th><th scope="col">Spent</th><th scope="col">Savings rate</th></tr></thead>
          <tbody>{flow.map(m=><tr key={m.month}><th scope="row">{monthLabel(m.month,true)}</th><td>{money(m.income)}</td><td>{money(m.expense)}</td><td>{pct(m.savingsRate)}</td></tr>)}</tbody></table></div>
      </details>
    </>}
  </section>;
}

function Bar({x,w,y,base,fill}:{x:number;w:number;y:number;base:number;fill:string}){
  const h=Math.max(0,base-y); if(h<0.5)return null; const r=Math.min(4,w/2,h);
  // Rounded top, square baseline.
  return <path d={`M${x},${base}V${y+r}Q${x},${y} ${x+r},${y}H${x+w-r}Q${x+w},${y} ${x+w},${y+r}V${base}Z`} fill={fill}/>;
}

export function niceCeil(value:number){
  if(value<=0)return 1; const exp=Math.pow(10,Math.floor(Math.log10(value))); const f=value/exp;
  return (f<=1?1:f<=2?2:f<=2.5?2.5:f<=5?5:10)*exp;
}

export function cashFlowSummary(flow:MonthFlow[]){
  const active=flow.filter(m=>m.income>0||m.expense>0);
  if(!active.length)return 'No transactions in this period.';
  const highest=active.reduce((a,b)=>b.expense>a.expense?b:a);
  const deficit=active.filter(m=>m.net<0).length;
  return `Highest spending was in ${monthLabel(highest.month,true)} (${money(highest.expense)}). ${deficit?`You spent more than you earned in ${deficit} of ${active.length} month${active.length===1?'':'s'}.`:`You earned more than you spent in every month with activity.`}`;
}

function CategoryChangesCard({data}:{data:InsightsData}){
  const titleId=useId(); const prev=monthLabel(shift(data.month,-1)); const cur=monthLabel(data.month);
  const rows=data.categories.slice(0,8); const max=Math.max(1,...rows.flatMap(r=>[r.current,r.previous]));
  return <section className="insight-card" aria-labelledby={titleId}>
    <div className="section-head"><div><small>{cur} so far vs {prev}</small><h2 id={titleId}>Spending by category</h2></div></div>
    {rows.length===0?<p className="muted insight-none">No spending in {cur} or {prev} yet.</p>:<ul className="category-changes">{rows.map(row=><li key={row.categoryId||'none'}>
      <div className="cc-head"><b>{row.icon?row.icon+' ':''}{row.name}</b><span>{money(row.current)}</span></div>
      <div className="cc-bars" aria-hidden="true"><i className="cur" style={{width:(row.current/max*100)+'%'}}/><i className="prev" style={{width:(row.previous/max*100)+'%'}}/></div>
      <small className={row.change>0?'up':row.change<0?'down':''}>{changeText(row,prev)}</small>
    </li>)}</ul>}
  </section>;
}

export function changeText(row:CategoryChange, prevLabel:string){
  if(row.previous<=0)return `New this month · nothing in ${prevLabel}`;
  if(row.change===0)return `Same as ${prevLabel} (${money(row.previous)})`;
  return `${row.change>0?'▲ Up':'▼ Down'} ${Math.abs(row.changePercent||0)}% vs ${prevLabel} (${money(row.previous)})`;
}
const shift=(month:string,delta:number)=>{const d=monthDate(month);d.setUTCMonth(d.getUTCMonth()+delta);return d.toISOString().slice(0,7);};

function TopMerchantsCard({data}:{data:InsightsData}){
  const titleId=useId(); const max=Math.max(1,...data.topMerchants.map(m=>m.total));
  return <section className="insight-card" aria-labelledby={titleId}>
    <div className="section-head"><div><small>Last {data.months} months</small><h2 id={titleId}>Top merchants</h2></div></div>
    {data.topMerchants.length===0?<p className="muted insight-none">No merchant spending yet.</p>:<ol className="top-merchants">{data.topMerchants.map((m,i)=><li key={m.merchantKey}>
      <span className="rank" aria-hidden="true">{i+1}</span>
      <div><div className="cc-head"><b>{m.name}</b><span>{money(m.total)}</span></div><div className="cc-bars" aria-hidden="true"><i className="cur" style={{width:(m.total/max*100)+'%'}}/></div><small>{m.count} payment{m.count===1?'':'s'}</small></div>
    </li>)}</ol>}
  </section>;
}

// ---------------------------------------------------------------------------------------------------------------
// Recurring payments: Subscriptions & EMIs, upcoming bills, price increases, dismiss false positives

export function RecurringSection({refreshKey}:{refreshKey?:unknown}){
  const [data,setData]=useState<RecurringData|null>(null); const [error,setError]=useState('');
  const [busy,setBusy]=useState<string|null>(null); const [toast,setToast]=useState<{key:string;name:string}|null>(null);
  const titleId=useId(); const upcomingId=useId();
  const load=useCallback(()=>requestJson<RecurringData>('/recurring').then(result=>{setData({items:result?.items||[],upcoming:result?.upcoming||[],priceIncreases:result?.priceIncreases||[],monthlyTotal:Number(result?.monthlyTotal||0),upcomingTotal:Number(result?.upcomingTotal||0),dismissed:result?.dismissed||[]});setError('');}).catch(cause=>setError(cause instanceof Error?cause.message:'Could not load recurring payments.')),[]);
  useEffect(()=>{void load();},[load,refreshKey]);
  const dismiss=async(item:RecurringItem)=>{setBusy(item.merchantKey);try{await requestJson('/recurring/dismissals',jsonInit('POST',{merchantKey:item.merchantKey,merchantName:item.merchantName}));setToast({key:item.merchantKey,name:item.merchantName});await load();}catch(cause){setError(cause instanceof Error?cause.message:'Could not dismiss.');}finally{setBusy(null);}};
  const restore=async(key:string)=>{setBusy(key);try{await requestJson('/recurring/dismissals/'+encodeURIComponent(key),{method:'DELETE'});setToast(null);await load();}catch(cause){setError(cause instanceof Error?cause.message:'Could not restore.');}finally{setBusy(null);}};
  const clearToast=useCallback(()=>setToast(null),[]);

  return <>
    <section className="insight-card" aria-labelledby={upcomingId}>
      <div className="section-head"><div><small>Next 30 days</small><h2 id={upcomingId}>Upcoming bills</h2></div>{data&&data.upcoming.length>0&&<span className="pill-total">{money(data.upcomingTotal)}</span>}</div>
      {error&&<div className="form-error" role="alert">{error}</div>}
      {!data?<SkeletonLines count={2} label="Loading upcoming bills"/>:data.upcoming.length===0?<p className="muted insight-none">{data.items.length?'Nothing expected in the next 30 days.':'No upcoming bills found yet. We spot them after 3 regular payments to the same merchant.'}</p>:
        <ul className="upcoming-list">{data.upcoming.map(item=><li key={item.merchantKey}><div className="due-date" aria-hidden="true"><b>{new Date(item.nextExpectedAt).getUTCDate()}</b><small>{monthLabel(item.nextExpectedAt.slice(0,7))}</small></div><div><b>{item.merchantName}</b><small>Expected {dateLabel(item.nextExpectedAt)} · {KIND[item.kind]}</small></div><span className="amount">{money(item.amount)}</span></li>)}</ul>}
    </section>

    <section className="insight-card" aria-labelledby={titleId}>
      <div className="section-head"><div><small>Detected from your payments</small><h2 id={titleId}>Subscriptions &amp; EMIs</h2></div>{data&&data.items.length>0&&<span className="pill-total">≈ {money(data.monthlyTotal)}/mo</span>}</div>
      {!data?<SkeletonLines count={3} label="Loading subscriptions"/>:<>
        {data.priceIncreases.length>0&&<p className="price-alert" role="note">⚠️ Price went up: {data.priceIncreases.map(item=>`${item.merchantName} ${money(item.priceIncrease!.from)} → ${money(item.priceIncrease!.to)}`).join(', ')}.</p>}
        {data.items.length===0?<p className="muted insight-none">No recurring payments detected yet. Subscriptions, EMIs and bills show up here once the same merchant is paid a similar amount at least 3 times on a regular schedule.</p>:
        <ul className="recurring-list">{data.items.map(item=><li key={item.merchantKey} className={item.status}>
          <div className="recurring-main">
            <div className="cc-head"><b>{item.merchantName}</b><span>{money(item.amount)}<small>/{FREQUENCY[item.frequency]}</small></span></div>
            <div className="recurring-tags"><span className={'kind '+item.kind}>{KIND[item.kind]}</span>{item.priceIncrease&&<span className="tag-up">▲ {item.priceIncrease.percent}%</span>}{item.status==='overdue'&&<span className="tag-overdue">May have stopped</span>}</div>
            <small>{item.occurrences} payments since {dateLabel(item.firstPaidAt)} · {item.status==='overdue'?`was expected ${dateLabel(item.nextExpectedAt)}`:`next ${dateLabel(item.nextExpectedAt)}`}</small>
          </div>
          <button type="button" className="dismiss-button" disabled={busy===item.merchantKey} onClick={()=>void dismiss(item)} aria-label={`${item.merchantName} is not a recurring payment`}>{busy===item.merchantKey?'…':'Not recurring'}</button>
        </li>)}</ul>}
        {data.dismissed.length>0&&<details className="dismissed-list"><summary>Hidden ({data.dismissed.length})</summary><ul>{data.dismissed.map(d=><li key={d.merchantKey}><span>{d.merchantName}</span><button type="button" className="link-button" disabled={busy===d.merchantKey} onClick={()=>void restore(d.merchantKey)} aria-label={`Show ${d.merchantName} again`}>Show again</button></li>)}</ul></details>}
      </>}
    </section>
    {toast&&<ActionToast label="Recurring payment hidden" message={`${toast.name} hidden from recurring payments.`} actionLabel="Undo" busy={busy===toast.key} onAction={()=>void restore(toast.key)} onDismiss={clearToast}/>}
  </>;
}

// ---------------------------------------------------------------------------------------------------------------
// Budget alerts (80% and 100%)

/** Home banner listing budgets at or above 80% this month. Renders nothing when all budgets are fine. */
export function BudgetAlertsBanner({refreshKey,onManage}:{refreshKey:unknown;onManage:()=>void}){
  const [alerts,setAlerts]=useState<BudgetAlert[]>([]);
  useEffect(()=>{let active=true;requestJson<BudgetAlerts>('/budgets/alerts').then(result=>{if(active)setAlerts(Array.isArray(result?.alerts)?result.alerts:[]);}).catch(()=>{if(active)setAlerts([]);});return()=>{active=false;};},[refreshKey]);
  if(!alerts.length)return null;
  const over=alerts.some(a=>a.level===100);
  return <section className={'budget-alerts '+(over?'over':'warning')} aria-label="Budget alerts">
    <div className="budget-alerts-head"><span aria-hidden="true">{over?'🚨':'⚠️'}</span><b>{over?'Over budget':'Close to your budget'}</b><span className="alert-badge" aria-label={`${alerts.length} budget alert${alerts.length===1?'':'s'}`}>{alerts.length}</span></div>
    <ul>{alerts.map(a=><li key={a.scope+(a.categoryId||'')}>{a.message} <span className="muted">({money(a.spent)} of {money(a.limit)})</span></li>)}</ul>
    <button type="button" className="link-button" onClick={onManage}>Review budgets →</button>
  </section>;
}

/** After a transaction is saved or approved, shows a toast if it pushed a budget past 80% or 100%. */
export function BudgetCrossingToast({transactionId,onDone}:{transactionId:string|null;onDone:()=>void}){
  const [message,setMessage]=useState('');
  useEffect(()=>{
    if(!transactionId){setMessage('');return;}
    let active=true;
    requestJson<BudgetAlerts>('/budgets/alerts?transactionId='+encodeURIComponent(transactionId))
      .then(result=>{if(!active)return;const crossed=Array.isArray(result?.crossed)?result.crossed:[];if(crossed.length)setMessage(crossed.map(a=>a.message).join(' '));else onDone();})
      .catch(()=>{if(active)onDone();});
    return()=>{active=false;};
  },[transactionId,onDone]);
  const dismiss=useCallback(()=>{setMessage('');onDone();},[onDone]);
  if(!message)return null;
  return <div className="budget-toast"><ActionToast label="Budget alert" message={`⚠️ ${message}`} onDismiss={dismiss} timeoutMs={9000}/></div>;
}
