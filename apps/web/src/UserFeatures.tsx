import { FormEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiUrl, dateLabel, jsonInit, money, parseAmount, requestJson } from './lib';

// ---------------------------------------------------------------------------------------------------------------
// Shared UI: confirm dialog, action toast, skeletons

export function ConfirmDialog({title,children,confirmLabel,cancelLabel='Cancel',danger=false,busy=false,requireText,error,onConfirm,onCancel}:{
  title:string;children:ReactNode;confirmLabel:string;cancelLabel?:string;danger?:boolean;busy?:boolean;requireText?:string;error?:string;onConfirm:()=>void;onCancel:()=>void;
}){
  const titleId=useId(); const bodyId=useId(); const inputId=useId();
  const [typed,setTyped]=useState('');
  const cancelRef=useRef<HTMLButtonElement>(null); const inputRef=useRef<HTMLInputElement>(null); const dialogRef=useRef<HTMLDivElement>(null);
  // Remember the control that opened the dialog and give focus back to it when the dialog closes.
  useEffect(()=>{const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;return()=>{if(opener&&opener.isConnected)opener.focus();};},[]);
  useEffect(()=>{(requireText?inputRef.current:cancelRef.current)?.focus();},[requireText]);
  // Escape closes; Tab and Shift+Tab stay inside the dialog (aria-modal).
  const latest=useRef({busy,onCancel}); latest.current={busy,onCancel};
  useEffect(()=>{const onKey=(event:KeyboardEvent)=>{
    if(event.key==='Escape'){if(!latest.current.busy){event.preventDefault();latest.current.onCancel();}return;}
    if(event.key!=='Tab'||!dialogRef.current)return;
    const focusable=[...dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])')];
    if(!focusable.length){event.preventDefault();return;}
    const first=focusable[0]; const last=focusable[focusable.length-1]; const current=document.activeElement;
    const inside=current instanceof Node&&dialogRef.current.contains(current);
    if(event.shiftKey&&(current===first||!inside)){event.preventDefault();last.focus();}
    else if(!event.shiftKey&&(current===last||!inside)){event.preventDefault();first.focus();}
  };window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[]);
  const ready=!requireText||typed.trim()===requireText;
  // Portaled to <body> so the dialog sits above the sticky header and bottom navigation.
  return createPortal(<div className="confirm-backdrop" onClick={event=>{if(event.target===event.currentTarget&&!busy)onCancel();}}>
    <div ref={dialogRef} className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}>
      <h2 id={titleId}>{title}</h2>
      <div id={bodyId} className="confirm-body">{children}</div>
      {requireText&&<label className="confirm-type" htmlFor={inputId}><span>Type <b>{requireText}</b> to confirm</span><input id={inputId} ref={inputRef} value={typed} onChange={e=>setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false}/></label>}
      {error&&<div className="form-error" role="alert">{error}</div>}
      <div className="confirm-actions">
        <button type="button" ref={cancelRef} onClick={onCancel} disabled={busy}>{cancelLabel}</button>
        <button type="button" className={danger?'danger':'primary'} onClick={onConfirm} disabled={busy||!ready}>{busy?'Working…':confirmLabel}</button>
      </div>
    </div>
  </div>,document.body);
}

export function ActionToast({label,message,actionLabel,busy,onAction,onDismiss,timeoutMs=8000}:{label:string;message:string;actionLabel?:string;busy?:boolean;onAction?:()=>void;onDismiss:()=>void;timeoutMs?:number}){
  // The latest onDismiss is read through a ref so a parent re-render (new callback identity) never restarts the timer.
  const dismissRef=useRef(onDismiss); dismissRef.current=onDismiss;
  useEffect(()=>{if(busy)return;const timer=window.setTimeout(()=>dismissRef.current(),timeoutMs);return()=>window.clearTimeout(timer);},[busy,timeoutMs,message]);
  return <div className="undo-toast" role="status" aria-label={label}>
    <span>{message}</span>
    {actionLabel&&onAction&&<><span aria-hidden="true">·</span><button type="button" onClick={onAction} disabled={busy}>{busy?'Working…':actionLabel}</button></>}
  </div>;
}

export function SkeletonLines({count=3,label='Loading'}:{count?:number;label?:string}){
  return <div className="skeleton-list" role="status" aria-label={label} aria-busy="true">{Array.from({length:count},(_,i)=><span key={i} className="skeleton-line"/>)}</div>;
}

export function LoadingSkeleton(){
  return <div className="app-shell"><header className="brandbar"><div className="brand">Expense<span>Pilot</span></div></header>
    <main className="screen" aria-busy="true">
      <div className="loading-card" role="status"><span className="spinner" aria-hidden="true"/>Loading your money…</div>
      <div className="skeleton-card" aria-hidden="true"><span className="skeleton-line wide"/><span className="skeleton-line"/><span className="skeleton-line short"/></div>
      <div className="skeleton-card" aria-hidden="true"><span className="skeleton-line"/><span className="skeleton-line short"/></div>
    </main>
  </div>;
}

// ---------------------------------------------------------------------------------------------------------------
// Category budgets

export type Budget = { categoryId:string; name:string; icon?:string|null; limit:number; spent:number; remaining:number; percent:number; status:'ok'|'warning'|'over' };

export function CategoryBudgets({refreshKey,onManage}:{refreshKey:unknown;onManage:()=>void}){
  const [budgets,setBudgets]=useState<Budget[]|null>(null); const [error,setError]=useState('');
  useEffect(()=>{let active=true;requestJson<{budgets?:Budget[]}>('/budgets').then(result=>{if(active){setBudgets(Array.isArray(result?.budgets)?result.budgets:[]);setError('');}}).catch(cause=>{if(active){setBudgets([]);setError(cause instanceof Error?cause.message:'Could not load budgets.');}});return()=>{active=false;};},[refreshKey]);
  const over=(budgets||[]).filter(budget=>budget.status==='over');
  return <section className="budget-card" aria-label="Category budgets">
    <div className="section-head"><div><small>This month</small><h2>Category budgets</h2></div><button type="button" className="link-button" onClick={onManage}>Manage →</button></div>
    {error&&<div className="form-error" role="alert">{error}</div>}
    {budgets===null?<SkeletonLines count={2} label="Loading budgets"/>:budgets.length===0?<div className="empty-cta"><p>Set a monthly budget on a category to track it here.</p><button type="button" className="primary-wide" onClick={onManage}>Set a budget</button></div>:<>
      {over.length>0&&<p className="budget-warning" role="note">⚠️ Over budget in {over.map(budget=>`${budget.name} by ${money(budget.spent-budget.limit)}`).join(', ')}.</p>}
      <ul className="budget-list">{budgets.map(budget=><li key={budget.categoryId} className={'budget-item '+budget.status}>
        <div className="budget-item-head"><b>{budget.icon?budget.icon+' ':''}{budget.name}</b><span>{money(budget.spent)} / {money(budget.limit)}</span></div>
        <div className="track" role="progressbar" aria-label={`${budget.name} budget used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100,budget.percent)} aria-valuetext={`${budget.percent}% used`}><i style={{width:Math.min(100,budget.percent)+'%'}}/></div>
        <small>{budget.status==='over'?`Over by ${money(budget.spent-budget.limit)}`:`${money(budget.remaining)} left · ${budget.percent}% used`}</small>
      </li>)}</ul>
    </>}
  </section>;
}

export function BudgetEditor({categoryId,categoryName,limit,onSaved}:{categoryId:string;categoryName:string;limit?:number|null;onSaved:(limit:number|null)=>void}){
  const [open,setOpen]=useState(false); const [value,setValue]=useState(limit?String(limit):''); const [error,setError]=useState(''); const [saving,setSaving]=useState(false);
  const inputId=useId(); const errorId=useId();
  const save=async(next:number|null)=>{setSaving(true);setError('');try{const result=await requestJson<{monthlyLimit:number|null}>('/categories/'+encodeURIComponent(categoryId)+'/budget',jsonInit('PATCH',{monthlyLimit:next}));onSaved(result?.monthlyLimit===undefined?next:result.monthlyLimit);setOpen(false);}catch(cause){setError(cause instanceof Error?cause.message:'Could not save budget.');}finally{setSaving(false);}};
  const submit=(event:FormEvent)=>{event.preventDefault();const amount=parseAmount(value);if(!Number.isFinite(amount)||amount<=0){setError('Enter a budget greater than zero, like 5000.');return;}void save(amount);};
  if(!open)return <button type="button" className="budget-edit small" aria-label={`${limit?'Edit':'Set'} budget for ${categoryName}`} onClick={()=>{setValue(limit?String(limit):'');setError('');setOpen(true);}}>{limit?'Edit budget':'Set budget'}</button>;
  return <form className="budget-editor" onSubmit={submit} noValidate>
    <label htmlFor={inputId}>Monthly budget for {categoryName}</label>
    <div className="limit-input"><span>₹</span><input id={inputId} inputMode="decimal" value={value} onChange={e=>{setValue(e.target.value);setError('');}} aria-invalid={Boolean(error)||undefined} aria-describedby={error?errorId:undefined} autoFocus placeholder="e.g. 5000"/></div>
    {error&&<small id={errorId} className="field-error">{error}</small>}
    <div className="limit-actions"><button type="submit" disabled={saving}>{saving?'Saving…':'Save'}</button>{limit?<button type="button" disabled={saving} onClick={()=>void save(null)}>Remove budget</button>:null}<button type="button" disabled={saving} onClick={()=>setOpen(false)}>Cancel</button></div>
  </form>;
}

// ---------------------------------------------------------------------------------------------------------------
// Friend settlements

export type Settlement = { id:string; amount:number; direction:'received'|'paid'; note?:string|null; settledAt:string };
type SettleFriend = { id:string; name:string; owed?:number; owes?:number };

export function SettleUpForm({friend,onSettled,onCancel}:{friend:SettleFriend;onSettled:(settlement:Settlement)=>void;onCancel:()=>void}){
  const owed=Number(friend.owed||0); const owes=Number(friend.owes||0); const outstanding=owed>0?owed:owes;
  const [amount,setAmount]=useState(String(outstanding)); const [note,setNote]=useState(''); const [error,setError]=useState(''); const [saving,setSaving]=useState(false);
  const amountId=useId(); const errorId=useId();
  const submit=async(event:FormEvent)=>{event.preventDefault();setError('');const value=parseAmount(amount);if(!Number.isFinite(value)||value<=0){setError('Enter an amount greater than zero.');return;}if(value>outstanding+0.005){setError(`That's more than the ${money(outstanding)} outstanding.`);return;}setSaving(true);try{const result=await requestJson<{settlement:Settlement}>('/friends/'+encodeURIComponent(friend.id)+'/settlements',jsonInit('POST',{amount:value,note:note.trim()||null}));onSettled(result.settlement);}catch(cause){setError(cause instanceof Error?cause.message:'Could not record the settlement.');}finally{setSaving(false);}};
  return <form className="settle-form" onSubmit={submit} noValidate aria-label={`Settle up with ${friend.name}`}>
    <p>{owed>0?`${friend.name} paid you back`:`You paid ${friend.name}`}. Outstanding: <b>{money(outstanding)}</b></p>
    <label htmlFor={amountId}>Amount settled</label>
    <div className="limit-input"><span>₹</span><input id={amountId} inputMode="decimal" value={amount} onChange={e=>{setAmount(e.target.value);setError('');}} aria-invalid={Boolean(error)||undefined} aria-describedby={error?errorId:undefined}/></div>
    <div className="settle-quick"><button type="button" onClick={()=>setAmount(String(outstanding))}>Full {money(outstanding)}</button><button type="button" onClick={()=>setAmount(String(Math.round(outstanding*50)/100))}>Half</button></div>
    <label>Note (optional)<input aria-label="Settlement note" value={note} onChange={e=>setNote(e.target.value)} maxLength={200} placeholder="e.g. UPI, cash"/></label>
    {error&&<small id={errorId} className="field-error" role="alert">{error}</small>}
    <div className="limit-actions"><button type="submit" disabled={saving}>{saving?'Saving…':'Record settlement'}</button><button type="button" onClick={onCancel} disabled={saving}>Cancel</button></div>
  </form>;
}

export function SettlementHistory({friendId,friendName,refreshKey}:{friendId:string;friendName:string;refreshKey:unknown}){
  const [items,setItems]=useState<Settlement[]|null>(null); const [error,setError]=useState('');
  useEffect(()=>{let active=true;setItems(null);requestJson<{settlements?:Settlement[]}>('/friends/'+encodeURIComponent(friendId)+'/settlements').then(result=>{if(active)setItems(Array.isArray(result?.settlements)?result.settlements:[]);}).catch(cause=>{if(active){setItems([]);setError(cause instanceof Error?cause.message:'Could not load history.');}});return()=>{active=false;};},[friendId,refreshKey]);
  return <div className="settle-history" aria-label={`Settlement history with ${friendName}`} role="region">
    {error&&<div className="form-error" role="alert">{error}</div>}
    {items===null?<SkeletonLines count={2} label="Loading settlement history"/>:items.length===0?<small className="muted">No settlements yet.</small>:<ul>{items.map(item=><li key={item.id}><span>{dateLabel(item.settledAt)}</span><span>{item.direction==='received'?`${friendName} paid you`:`You paid ${friendName}`}{item.note?` · ${item.note}`:''}</span><b>{money(item.amount)}</b></li>)}</ul>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------------------
// Account: export and deletion

export function AccountScreen({user,onBack,onDeleted}:{user:{name:string;email?:string};onBack:()=>void;onDeleted:()=>void}){
  const [confirming,setConfirming]=useState(false); const [deleting,setDeleting]=useState(false); const [error,setError]=useState('');
  const remove=async()=>{setDeleting(true);setError('');try{await requestJson('/account',jsonInit('DELETE',{confirm:'DELETE'}));setConfirming(false);onDeleted();}catch(cause){setError(cause instanceof Error?cause.message:'Could not delete your account.');}finally{setDeleting(false);}};
  return <div className="stack">
    <section className="page-intro compact"><div><div className="eyebrow">Your account</div><h1>Account &amp; data</h1><p>{user.name}{user.email?` · ${user.email}`:''}</p></div><span className="mini-illustration">🔐</span></section>
    <section className="form-card account-card" aria-labelledby="export-heading">
      <h2 id="export-heading">Export your data</h2>
      <p>Download your transactions, splits, settlements, friends, categories, budgets and merchant rules as a JSON file. AI conversations are not included.</p>
      <a className="primary-wide account-link" href={apiUrl('/account/export.json')} download>⇩ Download JSON export</a>
      <a className="secondary-link" href={apiUrl('/transactions/export.csv')}>Transactions only (CSV)</a>
    </section>
    <section className="form-card account-card" aria-labelledby="session-heading">
      <h2 id="session-heading">Session</h2>
      <a className="secondary-link" href={apiUrl('/auth/logout')}>Sign out</a>
    </section>
    <section className="form-card account-card danger-zone" aria-labelledby="delete-heading">
      <h2 id="delete-heading">Delete account</h2>
      <p>Deletes your ExpensePilot account and financial records. AI conversation history stored by the shared agent is not deleted. Google access must be revoked separately in your Google account. This can't be undone.</p>
      <button type="button" className="danger-button" onClick={()=>{setError('');setConfirming(true);}}>Delete my account…</button>
    </section>
    <button type="button" className="text-button" onClick={onBack}>← Back to home</button>
    {confirming&&<ConfirmDialog title="Delete your account?" confirmLabel="Delete account" danger busy={deleting} requireText="DELETE" error={error} onConfirm={()=>void remove()} onCancel={()=>setConfirming(false)}>
      <p>Your transactions, friends, settlements, categories, budgets and rules will be deleted, and you will be signed out. Shared-agent conversations remain, and Google access must be revoked separately.</p>
    </ConfirmDialog>}
  </div>;
}

export function AccountDeleted(){
  return <div className="app-shell"><main className="screen"><section className="empty app-error" role="status">👋<h3>Your account has been deleted</h3><p>Your ExpensePilot financial records were removed and you've been signed out. Shared-agent conversations remain, and Google access must be revoked separately.</p><a className="primary-wide account-link" href="./">Back to the start</a></section></main></div>;
}
