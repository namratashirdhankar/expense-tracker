import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Chat from './Chat';
import { apiUrl, compactMoney, dateLabel, istMonth, money, parseAmount, requestJson } from './lib';
import { AccountDeleted, AccountScreen, ActionToast, BudgetEditor, CategoryBudgets, ConfirmDialog, LoadingSkeleton, type Settlement, SettleUpForm, SettlementHistory, SkeletonLines } from './UserFeatures';
import Insights, { BudgetAlertsBanner, BudgetCrossingToast } from './Insights'; // Insights, recurring payments, budget alerts
import StatementImport from './StatementImport'; // CSV statement import
import { TagFilter, TagInput, TagSpending, TransactionTagEditor, saveTransactionTags, useTags } from './Tags'; // Tags (#goa-trip)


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
type Dashboard = { income:number; expenses:number; investments:number; saved:number; receivable:number; payable:number; pending:number; budget:number|null; monthExpenses?:number; budgetUsedPercent:number;
  /** Current IST month, approved transactions only (older Workers may not send these). */
  monthIncome?:number; monthSaved?:number; pendingCount?:number; topTags?:{name:string;count:number;spent:number}[] };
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
};
type ReviewItem = Transaction & { importedMessage?:{confidence?:string;sender?:string;subject?:string} };
type LearnedRule = { id:string; merchantKey:string; merchantName:string; others:{count:number;pending:number;approved:number} };
type RulePrompt = LearnedRule & { categoryId:string; subcategoryId:string|null };
type RuleApplied = { applicationId:string; updated:number; merchantName:string };
type RuleMatch = { ruleId:string; merchantName:string; category:{id:string;name:string;icon?:string|null}; subcategory:{id:string;name:string}|null };
const UNDO_TOAST_MS = 10_000;
const STATUS_TOAST_MS = 12_000;
type MerchantRule = { id:string; merchantKey:string; merchantName:string; category:{id:string;name:string;icon?:string}; subcategory?:{id:string;name:string}|null; updatedAt?:string };
type AppTab = 'home'|'transactions'|'review'|'add'|'friends'|'categories'|'chat'|'account'|'insights'|'import';
type SettledToast = { friendId:string; friendName:string; settlement:Settlement; message:string };
type SyncResult = { more?:boolean; recategorized?:number; repaired?:number; removedNonTransactions?:number; imported?:number; duplicates?:number; alreadyImported?:number; unparsed?:number; ignoredNonBank?:number; checked?:number; candidateMessages?:number; error?:string };

const emptyDashboard: Dashboard = { income:0, expenses:0, investments:0, saved:0, receivable:0, payable:0, pending:0, budget:null, monthExpenses:0, budgetUsedPercent:0 };


function applyApprovedTransaction(dashboard:Dashboard, tx:Transaction, direction:1|-1, adjustPending=false):Dashboard {
  const next = {...dashboard};
  if (adjustPending) { next.pending = Math.max(0, next.pending - direction); if (next.pendingCount != null) next.pendingCount = Math.max(0, next.pendingCount - direction); }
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
  // "This month" and the monthly limit track the current India-time month only (server values replace these on the next load).
  if (istMonth(tx.occurredAt) === istMonth()) {
    const incomeDelta = next.income - dashboard.income; const expenseDelta = next.expenses - dashboard.expenses;
    next.monthExpenses = (next.monthExpenses || 0) + expenseDelta;
    if (next.monthIncome != null) next.monthIncome += incomeDelta;
    if (next.monthSaved != null) next.monthSaved += incomeDelta - expenseDelta; // income minus spending, as the Worker defines it
  }
  next.budgetUsedPercent = next.budget && next.budget > 0 ? Math.min(100, Math.round(((next.monthExpenses || 0) / next.budget) * 100)) : 0;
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
  const [deleteTarget,setDeleteTarget] = useState<Transaction|null>(null); const [deleting,setDeleting] = useState(false); const [deleteError,setDeleteError] = useState('');
  const [tagging,setTagging] = useState<Set<string>>(new Set());
  const [savingLimit,setSavingLimit] = useState(false);
  const [rulePrompt,setRulePrompt] = useState<RulePrompt|null>(null);
  const [applyingRule,setApplyingRule] = useState(false);
  const [undoToast,setUndoToast] = useState<RuleApplied|null>(null);
  const [undoing,setUndoing] = useState(false);
  const [dataVersion,setDataVersion] = useState(0);
  const [accountDeleted,setAccountDeleted] = useState(false);
  const [tagFilter,setTagFilter] = useState(''); // Tags: transaction list filter
  const [budgetCheckId,setBudgetCheckId] = useState<string|null>(null); // transaction to check for a crossed budget threshold
  const clearBudgetCheck = useCallback(() => setBudgetCheckId(null), []);
  const autoSyncStarted = useRef(false);
  const tagQueues = useRef<Map<string,Promise<void>>>(new Map());
  const tagVersions = useRef<Record<string,number>>({});
  // Settlement Undo lives here (not in Friends) so leaving the Friends screen doesn't lose it.
  const [settledToast,setSettledToast] = useState<SettledToast|null>(null);
  const [undoingSettle,setUndoingSettle] = useState(false);
  const dismissSettledToast = useCallback(() => setSettledToast(null), []);
  const previousTab = useRef<AppTab|null>(null);

  // A new screen starts at the top, and focus moves to its heading so screen readers announce it.
  useEffect(() => {
    const previous = previousTab.current; previousTab.current = tab;
    if (previous === null || previous === tab) return;
    document.documentElement.scrollTop = 0; document.body.scrollTop = 0;
    const heading = document.querySelector<HTMLElement>('main h1');
    if (heading) { if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1'); heading.focus({ preventScroll:true }); }
  }, [tab]);

  const loadAll = useCallback(async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      const [b,d,r,t] = await Promise.all([
        requestJson<Bootstrap>('/bootstrap'),
        requestJson<Dashboard>('/dashboard'),
        requestJson<ReviewItem[]>('/review'),
        requestJson<Transaction[]>('/transactions'),
      ]);
      setBoot(b); setDashboard(d); setReview(r); setTransactions(t); setError(''); setDataVersion(v => v + 1);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load your data.');
      return false;
    } finally {
      if (showLoading) setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAll(true); }, [loadAll]);

  // Success messages fade after a few seconds; errors stay until dismissed.
  useEffect(() => {
    if (!status || error) return;
    const timer = window.setTimeout(() => setStatus(current => current === status ? '' : current), STATUS_TOAST_MS);
    return () => window.clearTimeout(timer);
  }, [status, error]);

  const syncEmail = useCallback(async (automatic = false) => {
    if (syncing) return;
    setSyncing(true);
    if (!automatic) setStatus('Syncing bank transactions…');
    try {
      const result = await requestJson<SyncResult>('/gmail/sync', { method:'POST' });
      const imported = Number(result.imported || 0);
      const duplicates = Number(result.duplicates || result.alreadyImported || 0);
      const ignored = Number(result.ignoredNonBank || 0);
      setStatus((imported > 0
        ? `${imported} new transaction${imported === 1 ? '' : 's'} added to Review.${duplicates ? ` ${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped.` : ''}`
        : `Sync complete. No new bank transactions.${ignored ? ` ${ignored} non-bank email${ignored === 1 ? '' : 's'} ignored.` : ''}`)
        + (result.removedNonTransactions ? ` Removed ${result.removedNonTransactions} offer${result.removedNonTransactions === 1 ? '' : 's'} or non-transaction email${result.removedNonTransactions === 1 ? '' : 's'} from Review.` : '')
        + (result.repaired ? ` Improved ${result.repaired} merchant name${result.repaired === 1 ? '' : 's'}.` : '')
        + (result.recategorized ? ` Sorted ${result.recategorized} Review item${result.recategorized === 1 ? '' : 's'} into categories.` : '')
        + (result.more ? ' More emails left to check — tap Sync again.' : ''));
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

  const approve = async (id:string, categoryId?:string, subcategoryId?:string, splitFriendIds:string[] = []) => {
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
    const split = splitFriendIds.length ? reviewSplitPayload(Number(item.amount), splitFriendIds, boot?.friends || []) : null;
    if (split) {
      approvedItem.type = 'FRIEND_EXPENSE';
      approvedItem.splits = split.map((part, index) => ({ id:`pending-${index}`, label:part.label, amount:part.amount, isUser:part.isUser, friendId:part.friendId ?? null }));
    }

    setApproving(current => new Set(current).add(id));
    setStatus('');
    setReview(current => current.filter(tx => tx.id !== id));
    setTransactions(current => current.map(tx => tx.id === id ? {...tx, reviewStatus:'APPROVED', type:approvedItem.type, splits:approvedItem.splits, category:approvedItem.category, subcategory:approvedItem.subcategory} : tx));
    setDashboard(current => applyApprovedTransaction(current, approvedItem, 1, true));

    try {
      const result = await requestJson<{ok:boolean;rule?:LearnedRule|null}>('/review/' + encodeURIComponent(id) + '/approve', {
        method:'PATCH', headers:{'content-type':'application/json'},
        body:JSON.stringify({ categoryId:finalCategoryId || null, subcategoryId:finalSubcategoryId || null, ...(split ? { split } : {}) }),
      });
      setStatus(split ? `Approved and split with ${splitFriendIds.length} friend${splitFriendIds.length === 1 ? '' : 's'}.` : 'Transaction approved and category saved.');
      setBudgetCheckId(id);
      if (finalCategoryId) offerRule(result?.rule, finalCategoryId, finalSubcategoryId || null);
      void loadAll(false);
    } catch (cause) {
      setReview(current => current.some(tx => tx.id === item.id) ? current : [item, ...current]);
      setTransactions(current => current.map(tx => tx.id === id ? {...tx, reviewStatus:'PENDING', type:item.type, splits:item.splits, category:item.category, subcategory:item.subcategory} : tx));
      setDashboard(current => applyApprovedTransaction(current, approvedItem, -1, true));
      setStatus(cause instanceof Error ? cause.message : 'Could not approve transaction.');
    } finally {
      setApproving(current => { const next = new Set(current); next.delete(id); return next; });
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    const target = deleteTarget;
    setDeleting(true); setDeleteError('');
    try {
      await requestJson('/transactions/' + encodeURIComponent(target.id), { method:'DELETE' });
      setReview(current => current.filter(tx => tx.id !== target.id));
      setTransactions(current => current.filter(tx => tx.id !== target.id));
      setDeleteTarget(null);
      setStatus(`Removed ${target.merchant || target.description}.`);
      void loadAll(false);
    } catch (cause) {
      setDeleteError(cause instanceof Error ? cause.message : 'Could not remove this transaction.');
    } finally {
      setDeleting(false);
    }
  };

  const saveLimit = async (limit:number) => {
    if (!Number.isFinite(limit) || limit <= 0) throw new Error('Enter a valid monthly spending limit.');
    const previous = dashboard;
    setDashboard({...dashboard,budget:limit,budgetUsedPercent:Math.min(100,Math.round(((dashboard.monthExpenses||0)/limit)*100))});
    setSavingLimit(true); setStatus('');
    try {
      const result = await requestJson<{monthlySpendingLimit:number}>('/settings/monthly-spending-limit', {
        method:'PATCH', headers:{'content-type':'application/json'}, body:JSON.stringify({ monthlySpendingLimit:limit }),
      });
      const persisted = Number(result.monthlySpendingLimit);
      setDashboard(current => ({...current,budget:persisted,budgetUsedPercent:persisted>0?Math.min(100,Math.round(((current.monthExpenses||0)/persisted)*100)):0}));
      setStatus('Monthly spending limit saved.');
    } catch (cause) { setDashboard(previous); throw cause; }
    finally { setSavingLimit(false); }
  };

  const transactionCreated = (transaction:Transaction, notice?:string) => {
    setTransactions(current => [transaction, ...current.filter(item => item.id !== transaction.id)]);
    setDashboard(current => applyApprovedTransaction(current, transaction, 1));
    setTab('transactions'); setStatus(notice || 'Transaction saved.'); setBudgetCheckId(transaction.id); void loadAll(false);
  };

  const settlementRecorded = (toast:SettledToast) => { setSettledToast(toast); void loadAll(false); };
  const undoSettlement = async () => {
    const toast = settledToast; if (!toast) return;
    setUndoingSettle(true);
    try {
      await requestJson('/friends/'+encodeURIComponent(toast.friendId)+'/settlements/'+encodeURIComponent(toast.settlement.id), { method:'DELETE' });
      setSettledToast(null); setStatus(`Settlement with ${toast.friendName} undone.`); void loadAll(false);
    } catch (cause) {
      setSettledToast(null); setStatus(cause instanceof Error ? cause.message : 'Could not undo the settlement.');
    } finally { setUndoingSettle(false); }
  };

  const categoryBudgetSaved = (categoryId:string, monthlyLimit:number|null) => {
    setBoot(current => current ? ({...current,categories:current.categories.map(item => item.id === categoryId ? {...item,monthlyLimit} : item)}) : current);
    setDataVersion(v => v + 1);
    setStatus(monthlyLimit ? `Budget saved: ${money(monthlyLimit)} a month.` : 'Budget removed.');
  };

  const categoryCreated = (category:Category) => {
    setBoot(current => current ? ({...current,categories:[...current.categories.filter(item => item.id !== category.id),category].sort((a,b)=>a.name.localeCompare(b.name))}) : current);
    setStatus('Category created.');
  };

  if (accountDeleted) return <AccountDeleted />;
  if (loading && !boot) return <LoadingSkeleton />;
  if (!boot) return <div className="app-shell"><main className="screen"><section className="empty app-error">⚠️<h3>Could not load ExpensePilot</h3><p>{error || 'Please try again.'}</p><button className="primary-wide" onClick={()=>void loadAll(true)}>Try again</button></section></main></div>;
  if (tab === 'chat') return <Chat onBack={() => { setTab('home'); void loadAll(false); }} onOpenForm={() => { setTab('add'); void loadAll(false); }} />;

  const initial = boot.user.name?.trim()?.[0]?.toUpperCase() || 'U';
  return <div className="app-shell">
    <div className="blob blob-a" /><div className="blob blob-b" /><div className="blob blob-c" />
    <header className="brandbar"><div className="brand-copy"><div className="brand">Expense<span>Pilot</span></div><div className="tagline">Small spends. Brighter tomorrows.</div></div><div className="header-actions"><button className={'assistant-button insights-button'+(tab==='insights'?' active':'')} type="button" onClick={()=>setTab('insights')} aria-label="Insights" aria-current={tab==='insights'?'page':undefined} title="Insights">📊<span>Insights</span></button><button className="assistant-button" type="button" onClick={()=>setTab('chat')} aria-label="Open AI assistant" title="AI assistant">💬<span>Ask AI</span></button><button className="sync-button" type="button" onClick={()=>void syncEmail(false)} disabled={syncing} aria-label="Sync bank transactions from Gmail">{syncing?'↻ Syncing…':'↻ Sync'}</button><button type="button" className={'avatar'+(tab==='account'?' active':'')} title={boot.user.name} aria-label="Account and data" aria-current={tab==='account'?'page':undefined} onClick={()=>setTab('account')}>{initial}</button></div></header>
    {(status || error) && <div className={'app-status '+(error?'error':'')} role={error?'alert':'status'}><span>{error || status}</span><button type="button" aria-label="Dismiss message" onClick={()=>{setStatus('');setError('')}}>×</button></div>}
    {rulePrompt && <RuleApplyPrompt prompt={rulePrompt} categories={boot.categories} applying={applyingRule} onYes={()=>void applyRuleToOthers(rulePrompt)} onNo={()=>{setRulePrompt(null);setStatus(`Rule saved. New ${rulePrompt.merchantName} transactions will be pre-filled.`);}}/>}
    {undoToast && <UndoToast applied={undoToast} undoing={undoing} onUndo={()=>void undoApply(undoToast)}/>}
    {settledToast && <ActionToast label="Settlement recorded" message={settledToast.message} actionLabel="Undo" busy={undoingSettle} onAction={()=>void undoSettlement()} onDismiss={dismissSettledToast} timeoutMs={10_000}/>}
    <BudgetCrossingToast transactionId={budgetCheckId} onDone={clearBudgetCheck}/>
    <main className="screen">
      {tab==='home'&&<Home onShowTag={tag=>{setTagFilter(tag);setTab('transactions');}} onImport={()=>setTab('import')} boot={boot} dashboard={dashboard} transactionCount={transactions.length} approvedCount={transactions.filter(item=>item.reviewStatus==='APPROVED').length} onFriends={()=>setTab('friends')} onReview={()=>setTab('review')} onAdd={()=>setTab('add')} onTransactions={()=>setTab('transactions')} onCategories={()=>setTab('categories')} onInsights={()=>setTab('insights')} onSaveLimit={saveLimit} savingLimit={savingLimit} dataVersion={dataVersion}/>}
      {tab==='insights'&&<Insights onBack={()=>setTab('home')} refreshKey={dataVersion}/>}
      {deleteTarget&&<ConfirmDialog title="Remove this transaction?" confirmLabel="Remove" danger busy={deleting} error={deleteError} onConfirm={()=>void confirmDelete()} onCancel={()=>{if(!deleting){setDeleteTarget(null);setDeleteError('');}}}><p>{deleteTarget.merchant||deleteTarget.description} · {money(Number(deleteTarget.amount))} on {dateLabel(deleteTarget.occurredAt)} will be deleted, with any splits and tags. If it came from Gmail or a CSV, it won't be imported again.</p></ConfirmDialog>}
      {tab==='transactions'&&<Transactions onDelete={tx=>{setDeleteError('');setDeleteTarget(tx);}} items={transactions} onAdd={()=>setTab('add')} tagFilter={tagFilter} onTagFilter={setTagFilter} onImport={()=>setTab('import')}/>}
      {tab==='review'&&<Review items={review} categories={boot.categories} pending={dashboard.pending} approving={approving} tagging={tagging} friends={boot.friends} onDelete={tx=>{setDeleteError('');setDeleteTarget(tx);}} onTag={tagReview} onApprove={approve} onImport={()=>setTab('import')}/>}
      {tab==='import'&&<StatementImport accounts={boot.accounts} onBack={()=>setTab('review')} onImported={()=>void loadAll(false)} onOpenReview={()=>setTab('review')}/>}
      {tab==='add'&&<AddTransaction boot={boot} onSaved={transactionCreated}/>}
      {tab==='friends'&&<Friends friends={boot.friends} receivable={dashboard.receivable} payable={dashboard.payable} onChanged={()=>void loadAll(false)} onSettled={settlementRecorded} refreshKey={dataVersion}/>}
      {tab==='categories'&&<Categories categories={boot.categories} onRemoved={id=>{setBoot(current=>current?{...current,categories:current.categories.filter(c=>c.id!==id)}:current);void loadAll(false);}} onCreated={categoryCreated} onBudgetSaved={categoryBudgetSaved}/>}
      {tab==='account'&&<AccountScreen user={boot.user} onBack={()=>setTab('home')} onDeleted={()=>setAccountDeleted(true)}/>}
    </main>
    <nav className="bottom-nav six-nav" aria-label="Main navigation">
      <Nav active={tab==='home'} icon="⌂" label="Home" onClick={()=>setTab('home')}/><Nav active={tab==='transactions'} icon="↕" label="Transactions" onClick={()=>setTab('transactions')}/><Nav active={tab==='review'} icon="▤" label="Review" badge={review.length||(dashboard.pendingCount??dashboard.pending)} onClick={()=>setTab('review')}/><button className="fab" aria-label="Add transaction" onClick={()=>setTab('add')}>＋</button><Nav active={tab==='friends'} icon="♟" label="Friends" onClick={()=>setTab('friends')}/><Nav active={tab==='categories'} icon="◫" label="Categories" onClick={()=>setTab('categories')}/>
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

function Nav({active,icon,label,badge,onClick}:{active:boolean;icon:string;label:string;badge?:number;onClick:()=>void}){ return <button className={'nav-item '+(active?'active':'')} aria-label={badge?`${label}, ${badge} waiting`:label} aria-current={active?'page':undefined} onClick={onClick}><span className="nav-icon">{icon}{badge?<b aria-hidden="true">{badge}</b>:null}</span><small>{label}</small></button>; }

function Home({onShowTag,onImport,boot,dashboard,transactionCount=0,approvedCount=0,onFriends,onReview,onAdd,onTransactions,onCategories,onInsights,onSaveLimit,savingLimit,dataVersion}:{onShowTag?:(tag:string)=>void;onImport?:()=>void;boot:Bootstrap;dashboard:Dashboard;transactionCount?:number;approvedCount?:number;onFriends?:()=>void;onReview:()=>void;onAdd:()=>void;onTransactions:()=>void;onCategories:()=>void;onInsights:()=>void;onSaveLimit:(limit:number)=>Promise<void>;savingLimit:boolean;dataVersion:number}){
  const [editingLimit,setEditingLimit]=useState(false); const [limitValue,setLimitValue]=useState(String(dashboard.budget||'')); const [limitError,setLimitError]=useState('');
  useEffect(()=>{if(!editingLimit)setLimitValue(String(dashboard.budget||''));},[dashboard.budget,editingLimit]);
  const monthSpent=dashboard.monthExpenses??0;
  // "This month" figures: current IST month, approved only. Older Workers without month fields fall back to the totals.
  const monthIncome=dashboard.monthIncome??dashboard.income; const monthExpenses=dashboard.monthExpenses??dashboard.expenses;
  const monthSaved=dashboard.monthSaved??(dashboard.monthIncome!=null?dashboard.monthIncome-monthExpenses:dashboard.saved);
  const waiting=dashboard.pendingCount??dashboard.pending;
  const submitLimit=async(event:FormEvent)=>{event.preventDefault();setLimitError('');try{await onSaveLimit(parseAmount(limitValue));setEditingLimit(false);}catch(cause){setLimitError(cause instanceof Error?cause.message:'Could not save limit.');}};
  return <div className="stack"><section className="hero"><div className="eyebrow">Hello, {boot.user.name} ✨</div><h1>Make your money<br/><em>feel lighter.</em></h1><p>One calm place for spending, saving and shared expenses.</p><div className="hero-art">🌿<span>☕</span>🌼</div></section>
    <FirstRunChecklist boot={boot} dashboard={dashboard} transactionCount={transactionCount} approvedCount={approvedCount} onImport={onImport} onReview={onReview} onSetLimit={()=>setEditingLimit(true)} onFriends={onFriends}/>
    <section className="month-card"><div className="section-head"><strong>This month</strong><button className="link-button" onClick={onTransactions}>All transactions →</button></div><div className="metric-grid"><Metric label="Income" amount={monthIncome} tone="mint"/><Metric label="Spent" amount={monthExpenses} tone="pink"/><Metric label="Saved" amount={monthSaved} tone="yellow"/></div><p className="month-note">Approved transactions only{waiting>0&&<> · <button type="button" className="link-button inline" onClick={onReview}>{waiting} waiting in Review</button></>}</p><div className="budget">{/* No limit set: ask for one instead of showing a made-up number. */}{dashboard.budget==null&&!editingLimit?<div className="limit-prompt"><div><b>Set a monthly limit</b><p>Spent {money(monthSpent)} this month. Pick a limit to track it and get alerts at 80% and 100%.</p></div><button type="button" className="budget-edit" onClick={()=>setEditingLimit(true)}>Set a monthly limit</button></div>:<><div className="budget-title-row"><b>Monthly spending</b><span>{money(monthSpent)}{dashboard.budget!=null&&<> / {money(dashboard.budget)}</>}</span></div>{dashboard.budget!=null&&<><div className="track" role="progressbar" aria-label="Monthly limit used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={dashboard.budgetUsedPercent}><i style={{width:dashboard.budgetUsedPercent+'%'}}/></div><div className="budget-note">{dashboard.budget>0&&monthSpent>dashboard.budget?<>⚠️ <b>Over your limit by {money(monthSpent-dashboard.budget)}</b></>:<>🎯 <b>{Math.max(0,100-dashboard.budgetUsedPercent)}% left</b> before your limit</>}</div></>}</>}{!editingLimit?(dashboard.budget!=null&&<div className="budget-limit-row"><div><small>Monthly spending limit</small><b>{money(dashboard.budget)}</b></div><button type="button" className="budget-edit" onClick={()=>setEditingLimit(true)}>Edit limit</button></div>):<form className="budget-limit-form" onSubmit={submitLimit}><label><small>Monthly spending limit</small><div className="limit-input"><span>₹</span><input aria-label="Monthly spending limit" inputMode="decimal" value={limitValue} onChange={e=>setLimitValue(e.target.value)} autoFocus/></div></label><div className="limit-actions"><button type="submit" disabled={savingLimit}>{savingLimit?'Saving…':'Save'}</button><button type="button" onClick={()=>{setEditingLimit(false);setLimitError('');setLimitValue(String(dashboard.budget??''));}}>Cancel</button></div>{limitError&&<small className="inline-error" role="alert">{limitError}</small>}</form>}</div></section>
    <BudgetAlertsBanner refreshKey={dataVersion} onManage={onCategories}/>
    <CategoryBudgets refreshKey={dataVersion} onManage={onCategories}/>
    {!!dashboard.topTags?.length&&<section className="top-tags" aria-label="Top tags"><div className="section-head"><strong>Top tags</strong><small>Approved spending</small></div><ul>{dashboard.topTags.map(tag=><li key={tag.name}><button type="button" className="tag-chip" aria-label={`Show transactions tagged ${tag.name}`} onClick={()=>onShowTag?.(tag.name)}>#{tag.name}</button><span>{tag.count} txn{tag.count===1?'':'s'}</span><b>{money(tag.spent)}</b></li>)}</ul></section>}
    <TagSpending refreshKey={dataVersion} onShowTransactions={onShowTag}/>
    <div className="section-title"><h2>Your categories</h2></div><section className="category-row">{boot.categories.filter(c=>c.kind!=='income').slice(0,4).map((c,i)=><div className={'cat-card c'+i} key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><b>{c.name}</b><small>{c.subcategories.length} subcategor{c.subcategories.length===1?'y':'ies'}</small></div>)}{boot.categories.filter(c=>c.kind!=='income').length===0&&<div className="mini-empty">No expense categories yet. <button type="button" className="link-button" onClick={onCategories}>Create one →</button></div>}</section>
    <div className="section-title"><h2>Quick actions</h2></div><section className="quick-grid"><button className="quick-card" onClick={onReview}><span className="quick-emoji">💌</span><div><b>Review transactions</b><small>{dashboard.pending} waiting for review</small></div><i>→</i></button><button className="quick-card green" onClick={onAdd}><span className="quick-emoji">＋</span><div><b>Add transaction</b><small>Expense, income or investment</small></div><i>→</i></button>{onImport&&<button className="quick-card" onClick={onImport}><span className="quick-emoji">📄</span><div><b>Import a statement</b><small>Upload a bank or card CSV</small></div><i>→</i></button>}<button className="quick-card" onClick={onInsights}><span className="quick-emoji">📊</span><div><b>Insights</b><small>Trends, savings rate, subscriptions &amp; bills</small></div><i>→</i></button></section>
    <section className="friend-summary"><div><small>You are owed</small><b className="positive">{money(dashboard.receivable)}</b></div><span>↔</span><div><small>You owe</small><b className="negative">{money(dashboard.payable)}</b></div></section>
  </div>;
}
// First-run checklist on Home: ticks itself off from existing data and can be dismissed (remembered per browser).
const CHECKLIST_KEY='expensepilot.firstRunChecklist.dismissed';
function checklistDismissed(){try{return window.localStorage.getItem(CHECKLIST_KEY)==='1';}catch{return false;}}
function FirstRunChecklist({boot,dashboard,transactionCount,approvedCount,onImport,onReview,onSetLimit,onFriends}:{boot:Bootstrap;dashboard:Dashboard;transactionCount:number;approvedCount:number;onImport?:()=>void;onReview:()=>void;onSetLimit:()=>void;onFriends?:()=>void}){
  const [dismissed,setDismissed]=useState(checklistDismissed);
  const steps=[
    {id:'connect',label:'Connect Gmail or import a CSV',done:Boolean(boot.gmail?.gmailConnectedAt)||transactionCount>0,action:onImport,actionLabel:'Import CSV'},
    {id:'approve',label:'Approve your first Review item',done:approvedCount>0,action:onReview,actionLabel:'Open Review'},
    {id:'limit',label:'Set a monthly limit',done:dashboard.budget!=null,action:onSetLimit,actionLabel:'Set limit'},
    {id:'friend',label:'Add a friend to split with',done:boot.friends.length>0,action:onFriends,actionLabel:'Add friend'},
  ];
  const doneCount=steps.filter(step=>step.done).length;
  if(dismissed||doneCount===steps.length)return null;
  const dismiss=()=>{setDismissed(true);try{window.localStorage.setItem(CHECKLIST_KEY,'1');}catch{/* hidden for this visit only */}};
  return <section className="first-run" aria-labelledby="first-run-title">
    <div className="section-head"><div><small>{doneCount} of {steps.length} done</small><h2 id="first-run-title">Get started</h2></div><button type="button" className="link-button" onClick={dismiss} aria-label="Dismiss the getting started checklist">Dismiss</button></div>
    <div className="first-run-track" aria-hidden="true"><i style={{width:`${(doneCount/steps.length)*100}%`}}/></div>
    <ol>{steps.map(step=><li key={step.id} className={step.done?'done':''}><span className="first-run-check" aria-hidden="true">{step.done?'✓':''}</span><span className="first-run-label">{step.label}<span className="sr-only">{step.done?' (done)':' (not done yet)'}</span></span>{!step.done&&step.action&&<button type="button" className="first-run-action" onClick={step.action}>{step.actionLabel}</button>}</li>)}</ol>
  </section>;
}

/** Tiles show whole rupees (₹1.2L for lakhs) so amounts fit at 360px; the exact amount is in the tooltip and accessible name. */
function Metric({label,amount,tone}:{label:string;amount:number;tone:string}){const exact=money(amount);return <div className={'metric '+tone} role="group" aria-label={`${label}: ${exact}`}><small aria-hidden="true">{label}</small><b title={exact} aria-hidden="true">{compactMoney(amount)}</b></div>;}

function Transactions({items,onAdd,onDelete,tagFilter='',onTagFilter,onImport}:{onDelete?:(tx:Transaction)=>void;items:Transaction[];onAdd:()=>void;tagFilter?:string;onTagFilter?:(tag:string)=>void;onImport?:()=>void}){
  const {assignments:tagAssignments}=useTags();
  const [filter,setFilter]=useState<'ALL'|'EXPENSE'|'INCOME'|'INVESTMENT'|'TRANSFER'>('ALL'); const [query,setQuery]=useState(''); const [sort,setSort]=useState('date-desc'); const [page,setPage]=useState(1); const pageSize=10;
  const filtered=useMemo(()=>items.filter(item=>{const matchesType=filter==='ALL'||item.type===filter||(filter==='EXPENSE'&&item.type==='FRIEND_EXPENSE');const haystack=[item.description,item.merchant,item.category?.name,item.subcategory?.name,item.account?.name,item.transferAccount?.name,item.payer?.name,...(tagAssignments[item.id]||[]).map(tag=>'#'+tag)].filter(Boolean).join(' ').toLowerCase();const matchesTag=!tagFilter||(tagAssignments[item.id]||[]).includes(tagFilter);return matchesType&&matchesTag&&haystack.includes(query.trim().toLowerCase());}).sort((a,b)=>{if(sort==='date-asc')return +new Date(a.occurredAt)-+new Date(b.occurredAt);if(sort==='amount-desc')return Number(b.amount)-Number(a.amount);if(sort==='amount-asc')return Number(a.amount)-Number(b.amount);if(sort==='name-asc')return (a.merchant||a.description).localeCompare(b.merchant||b.description);return +new Date(b.occurredAt)-+new Date(a.occurredAt);}),[items,filter,query,sort,tagFilter,tagAssignments]);
  useEffect(()=>setPage(1),[filter,query,sort,tagFilter]);
  const pages=Math.max(1,Math.ceil(filtered.length/pageSize)); const safePage=Math.min(page,pages); const visible=filtered.slice((safePage-1)*pageSize,safePage*pageSize);
  return <div className="stack"><section className="page-intro transactions-intro"><div><div className="eyebrow">Everything in one place</div><h1>Transactions</h1><p>{items.length} total record{items.length===1?'':'s'} across income, expenses, investments and transfers.</p></div><span className="mini-illustration">🧾✨</span></section>
    <div className="transaction-toolbar"><div className="transaction-search"><span>⌕</span><input aria-label="Search transactions" placeholder="Search merchant, category or account" value={query} onChange={e=>setQuery(e.target.value)}/></div><select aria-label="Sort transactions" className="transaction-sort" value={sort} onChange={e=>setSort(e.target.value)}><option value="date-desc">Newest first</option><option value="date-asc">Oldest first</option><option value="amount-desc">Amount: high to low</option><option value="amount-asc">Amount: low to high</option><option value="name-asc">Name: A to Z</option></select><a className="export-button" href={apiUrl('/transactions/export.csv')}>⇩ Export CSV</a>{onTagFilter&&<TagFilter value={tagFilter} onChange={onTagFilter}/>}{onImport&&<button type="button" className="export-button" onClick={onImport}>⇪ Import CSV</button>}</div>
    <div className="filter-pills transaction-filters" role="tablist" aria-label="Transaction filters">{(['ALL','EXPENSE','INCOME','INVESTMENT','TRANSFER'] as const).map(value=><button key={value} role="tab" aria-selected={filter===value} className={filter===value?'selected':''} onClick={()=>setFilter(value)}>{value==='ALL'?'All':titleCase(value)}</button>)}</div>
    <section className="transaction-list">{visible.length===0&&<div className="empty">🪴<h3>No transactions found</h3><p>{items.length?'Try another filter or search.':'Sync Gmail or add your first transaction.'}</p>{items.length?(query||filter!=='ALL'||tagFilter)&&<button type="button" className="primary-wide" onClick={()=>{setQuery('');setFilter('ALL');onTagFilter?.('');}}>Clear filters</button>:<button type="button" className="primary-wide" onClick={onAdd}>＋ Add your first transaction</button>}</div>}{visible.map(item=><article className="transaction-card" key={item.id}><div className={'transaction-icon '+transactionTone(item.type)}>{transactionEmoji(item.type,item.category?.icon)}</div><div className="transaction-main"><div className="row transaction-title-row"><b>{item.merchant||item.description}</b><strong className={item.type==='INCOME'?'amount-in':item.type==='TRANSFER'?'amount-transfer':'amount-out'}>{item.type==='INCOME'?'+':item.type==='TRANSFER'?'↔ ':'-'}{money(Number(item.amount))}</strong></div><div className="transaction-meta"><span>{dateLabel(item.occurredAt)}</span><span>•</span><span>{item.category?.name||titleCase(item.type)}</span>{item.subcategory?.name&&<><span>•</span><span>{item.subcategory.name}</span></>}</div><div className="transaction-bottom"><small>{item.type==='TRANSFER'?`${item.account?.name||'From account'} → ${item.transferAccount?.name||'To account'}`:(item.payer?`Paid by ${item.payer.name}`:`${item.account?.name||'No account'}${item.account?.maskedId?' '+item.account.maskedId:''}`)}</small><span className={'status-chip '+item.reviewStatus.toLowerCase()}>{titleCase(item.reviewStatus)}</span></div>{!!item.splits?.length&&<div className="split-summary">👯 {item.payer?`${item.payer.name} paid · `:'You paid · '}split with {item.splits.filter(s=>!s.isUser).length} friend{item.splits.filter(s=>!s.isUser).length===1?'':'s'}</div>}<TransactionTagEditor transactionId={item.id} compact onSelectTag={onTagFilter}/>{onDelete&&<button type="button" className="link-button tx-delete" aria-label={`Delete ${item.merchant||item.description}`} onClick={()=>onDelete(item)}>Delete</button>}</div></article>)}</section>
    {filtered.length>pageSize&&<div className="pagination" aria-label="Transaction pagination"><button disabled={safePage<=1} onClick={()=>setPage(p=>Math.max(1,p-1))}>← Previous</button><span>Page {safePage} of {pages}</span><button disabled={safePage>=pages} onClick={()=>setPage(p=>Math.min(pages,p+1))}>Next →</button></div>}
  </div>;
}

function Review({items,categories,friends=[],onDelete,pending,onApprove,onTag,approving,tagging,onImport}:{onImport?:()=>void;onDelete?:(tx:Transaction)=>void;items:ReviewItem[];categories:Category[];friends?:Friend[];pending:number;onApprove:(id:string,categoryId?:string,subcategoryId?:string,splitFriendIds?:string[])=>Promise<void>;onTag:(id:string,categoryId:string,subcategoryId?:string)=>void;approving:Set<string>;tagging:Set<string>}){
  const [splitOpen,setSplitOpen]=useState<Record<string,boolean>>({}); const [splitWith,setSplitWith]=useState<Record<string,string[]>>({});
  const toggleSplitFriend=(itemId:string,friendId:string)=>setSplitWith(current=>{const list=current[itemId]||[];return {...current,[itemId]:list.includes(friendId)?list.filter(id=>id!==friendId):[...list,friendId]};});
  const [filter,setFilter]=useState<'all'|'attention'>('all'); const needsAttention=items.filter(item=>(item.importedMessage?.confidence||'medium')!=='high'); const visibleItems=filter==='all'?items:needsAttention;
  return <div className="stack"><section className="page-intro review-intro"><div className="review-intro-copy"><div className="eyebrow">Review · tag · approve</div><h1>Review Inbox <sup>{pending}</sup></h1><p>Choose the category for each amount, then approve it. Category changes save automatically.</p></div><span className="mini-illustration">💌🏷️</span></section>{onImport&&<button type="button" className="import-cta" onClick={onImport}>⇪ Import a CSV statement</button>}<div className="filter-pills" role="tablist" aria-label="Review filters"><button role="tab" aria-selected={filter==='all'} className={filter==='all'?'selected':''} onClick={()=>setFilter('all')}>All <b>{items.length}</b></button><button role="tab" aria-selected={filter==='attention'} className={filter==='attention'?'selected':''} onClick={()=>setFilter('attention')}>Needs attention <b>{needsAttention.length}</b></button></div><section className="review-list">{visibleItems.length===0&&<div className="empty">🎉<h3>You're all caught up</h3><p>No transactions need review in this view.</p></div>}{visibleItems.map(item=>{const categoryOptions=categories.filter(category=>item.type==='INCOME'?category.kind==='income'||category.name==='Salary':category.kind!=='income');const selectedCategory=categoryOptions.find(category=>category.id===item.category?.id);const canApprove=categoryOptions.length===0||Boolean(selectedCategory);const isSavingTag=tagging.has(item.id);return <article className="review-card review-card-v2" key={item.id}><div className="review-card-head"><div className="review-merchant-block"><div className="merchant-logo">{merchantEmoji(item.merchant)}</div><div className="review-merchant-copy"><b title={item.merchantRaw||undefined}>{item.merchant||item.description}</b><small>{dateLabel(item.occurredAt)} · {item.account?.name||'Bank email'}</small></div></div><strong className="review-amount">{money(Number(item.amount))}</strong></div><div className="review-context-row"><span className="confidence">✦ {item.importedMessage?.confidence||'medium'} confidence</span>{item.categorySource==='rule'?<span className="rule-chip">✦ From your rule</span>:<span className="review-source">{item.importedMessage?(item.importedMessage.sender?.startsWith('CSV statement')?'Imported from CSV statement':'Imported from Gmail'):'Added manually'}</span>}</div><div className="review-tag-panel"><div className="review-tag-heading"><div><b>Tag this amount</b><small>Pick the category this transaction belongs to</small></div><span className={'review-tag-state '+(isSavingTag?'saving':'')}>{isSavingTag?'Saving…':'Auto-save'}</span></div><div className="review-category-chips" aria-label={`Categories for ${item.merchant||item.description}`}>{categoryOptions.map(category=><button type="button" key={category.id} className={'review-category-chip '+(selectedCategory?.id===category.id?'selected':'')} aria-pressed={selectedCategory?.id===category.id} onClick={()=>onTag(item.id,category.id,'')}><span>{category.icon||'✨'}</span>{category.name}</button>)}</div>{selectedCategory?.subcategories.length?<label className="review-subcategory">Subcategory<select aria-label={`Subcategory for ${item.merchant||item.description}`} value={item.subcategory?.id||''} onChange={event=>onTag(item.id,selectedCategory.id,event.target.value)}><option value="">No subcategory</option>{selectedCategory.subcategories.map(subcategory=><option key={subcategory.id} value={subcategory.id}>{subcategory.name}</option>)}</select></label>:null}{!canApprove&&<div className="review-uncategorized-note">Choose a category before approving this amount.</div>}</div><TransactionTagEditor transactionId={item.id}/>{item.importedMessage&&!item.importedMessage.sender?.startsWith('CSV statement')&&<ReviewEmail transactionId={item.id}/>}{item.type==='EXPENSE'&&friends.length>0&&!(item.splits?.length)&&<ReviewSplit item={item} friends={friends} open={Boolean(splitOpen[item.id])} selected={splitWith[item.id]||[]} onToggleOpen={()=>setSplitOpen(current=>({...current,[item.id]:!current[item.id]}))} onToggleFriend={friendId=>toggleSplitFriend(item.id,friendId)}/>}{(()=>{const chosen=splitOpen[item.id]?(splitWith[item.id]||[]):[];return <button className="approve approve-wide" aria-label="Approve" disabled={approving.has(item.id)||!canApprove} onClick={()=>void onApprove(item.id,item.category?.id,item.subcategory?.id,chosen)}>{approving.has(item.id)?'Approving…':chosen.length?`Approve & split with ${chosen.length} →`:'Approve & save category →'}</button>;})()}{onDelete&&<button type="button" className="link-button review-remove" aria-label={`Remove ${item.merchant||item.description}`} disabled={approving.has(item.id)} onClick={()=>onDelete(item)}>Not a real transaction? Remove</button>}</article>;})}</section></div>;
}

/** Equal split payload for a Review item you paid: your share plus one share per chosen friend. */
function reviewSplitPayload(total:number, friendIds:string[], friends:Friend[]):{label:string;amount:number;isUser:boolean;friendId?:string}[]{const shares=equalSplit(total,friendIds);return [{label:'Me',amount:shares.me,isUser:true},...friendIds.map(id=>({label:friends.find(f=>f.id===id)?.name||'Friend',amount:shares.friends[id],isUser:false,friendId:id}))];}
function ReviewEmail({transactionId}:{transactionId:string}){
  const [open,setOpen]=useState(false);const [email,setEmail]=useState<{subject:string;from:string;date:string|null;text:string}|null>(null);const [error,setError]=useState('');const [loading,setLoading]=useState(false);
  const toggle=async()=>{const next=!open;setOpen(next);if(!next||email||loading)return;setLoading(true);setError('');try{setEmail(await requestJson('/transactions/'+encodeURIComponent(transactionId)+'/email'));}catch(cause){setError(cause instanceof Error?cause.message:'Could not load the email.');}finally{setLoading(false);}};
  return <div className="review-email"><button type="button" className="link-button" aria-expanded={open} onClick={()=>void toggle()}>{open?'Hide email':'View email'}</button>{open&&<div className="review-email-body" role="region" aria-label="Original bank email">{loading&&<p>Loading email…</p>}{error&&<p className="error">{error}</p>}{email&&<><b>{email.subject}</b><small>{email.from}</small><pre>{email.text}</pre></>}</div>}</div>;
}

function ReviewSplit({item,friends,open,selected,onToggleOpen,onToggleFriend}:{item:ReviewItem;friends:Friend[];open:boolean;selected:string[];onToggleOpen:()=>void;onToggleFriend:(friendId:string)=>void}){
  const shares=equalSplit(Number(item.amount),selected); const label=item.merchant||item.description;
  return <div className="review-split"><label className="review-split-toggle"><input type="checkbox" aria-label={`Split ${label} with friends`} checked={open} onChange={onToggleOpen}/><span>Split with friends <small>(you paid, split equally)</small></span></label>{open&&<><div className="friend-picker">{friends.map(friend=><label key={friend.id} className={selected.includes(friend.id)?'selected':''}><input type="checkbox" aria-label={`Split ${label} with ${friend.name}`} checked={selected.includes(friend.id)} onChange={()=>onToggleFriend(friend.id)}/><span className="person-avatar">{friend.name[0]}</span><span>{friend.name}</span></label>)}</div>{selected.length>0?<p className="review-split-summary" aria-live="polite">Your share {money(shares.me)} · each friend owes {money(shares.friends[selected[0]])}</p>:<p className="review-split-summary">Pick who shared this expense.</p>}</>}</div>;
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

function AddTransaction({boot,onSaved}:{boot:Bootstrap;onSaved:(transaction:Transaction,notice?:string)=>void}){
  type TxType='EXPENSE'|'INCOME'|'TRANSFER'|'INVESTMENT';
  const [txTags,setTxTags]=useState<string[]>([]); // Tags
  const [type,setType]=useState<TxType>('EXPENSE'); const [amount,setAmount]=useState(''); const [description,setDescription]=useState(''); const [categoryId,setCategoryId]=useState(AUTO_CATEGORY); const [subcategoryId,setSubcategoryId]=useState(''); const [accountId,setAccountId]=useState(boot.accounts[0]?.id||''); const [transferAccountId,setTransferAccountId]=useState(boot.accounts[1]?.id||''); const [split,setSplit]=useState(false); const [selectedFriends,setSelectedFriends]=useState<string[]>([]); const [splitMode,setSplitMode]=useState<'equal'|'unequal'>('equal'); const [customAmounts,setCustomAmounts]=useState<Record<string,string>>({me:''}); const [paidBy,setPaidBy]=useState<'me'|string>('me'); const [saving,setSaving]=useState(false); const [error,setError]=useState(''); const [errorField,setErrorField]=useState<''|'amount'|'description'|'category'|'accounts'|'split'>('');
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
  const total=parseAmount(amount)||0; const equal=equalSplit(total,selectedFriends); const customTotal=(Number(customAmounts.me)||0)+selectedFriends.reduce((sum,id)=>sum+(Number(customAmounts[id])||0),0);
  const toggleFriend=(id:string)=>setSelectedFriends(current=>current.includes(id)?current.filter(item=>item!==id):[...current,id]);
  const fail=(field:typeof errorField,message:string)=>{setError(message);setErrorField(field);};
  const submit=async(e:FormEvent)=>{e.preventDefault();setError('');setErrorField('');const amountValue=parseAmount(amount);if(!Number.isFinite(amountValue)||amountValue<=0){fail('amount','Enter an amount greater than zero, like 250 or 99.50.');return;}if(!description.trim()){fail('description','Add a short description, like “Dinner at Toit”.');return;}if(type==='TRANSFER'&&(!accountId||!transferAccountId||accountId===transferAccountId)){fail('accounts','Choose two different accounts for the transfer.');return;}if(auto&&currentMatch&&!currentMatch.match){fail('category',noRuleMessage);return;}const payload:any={amount:amountValue,description:description.trim(),categoryId:auto?null:categoryId||null,subcategoryId:auto?null:subcategoryId||null,accountId:accountId||null,transferAccountId:type==='TRANSFER'?transferAccountId:null,type};if(auto)payload.autoCategory=true;if(type==='EXPENSE'&&split){if(!selectedFriends.length){fail('split','Choose at least one friend to split with.');return;}if(splitMode==='unequal'&&Math.abs(customTotal-total)>0.01){fail('split',`Split amounts must add up to ${money(total)}.`);return;}payload.paidByFriendId=paidBy==='me'?null:paidBy;payload.split=[{label:'Me',amount:splitMode==='equal'?equal.me:Number(customAmounts.me)||0,isUser:true},...selectedFriends.map(id=>{const friend=boot.friends.find(f=>f.id===id)!;return {label:friend.name,amount:splitMode==='equal'?equal.friends[id]:Number(customAmounts[id])||0,friendId:id,isUser:false};})];if(paidBy!=='me')payload.accountId=null;}setSaving(true);try{const transaction=await requestJson<Transaction>('/transactions',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});let notice:string|undefined;if(txTags.length){try{await saveTransactionTags(transaction.id,txTags);}catch{notice="Saved, but tags couldn't be added — try again from the transaction list.";}}onSaved(transaction,notice);setTxTags([]);setErrorField('');setAmount('');setDescription('');setSelectedFriends([]);setSplit(false);setPaidBy('me');}catch(cause){setError(cause instanceof Error?cause.message:'Could not save this transaction.');}finally{setSaving(false);}};
  const title=type==='EXPENSE'?'Add expense':type==='INCOME'?'Add income':type==='TRANSFER'?'Add transfer':'Add investment';
  return <form className="stack" onSubmit={submit}><section className="page-intro compact"><div><div className="eyebrow">New transaction</div><h1>{title}</h1></div><span className="mini-illustration">🧾🌸</span></section><div className="type-tabs" role="tablist" aria-label="Transaction type">{([['EXPENSE','Expense'],['INCOME','Income'],['TRANSFER','Transfer'],['INVESTMENT','Investment']] as [TxType,string][]).map(([value,label])=><button key={value} role="tab" aria-selected={type===value} type="button" className={type===value?'active':''} onClick={()=>setType(value)}>{label}</button>)}</div>
    <section className="form-card"><label>Amount<div className="money-input"><span>₹</span><input aria-label="Amount" value={amount} onChange={e=>{setAmount(e.target.value);if(errorField==='amount'){setError('');setErrorField('');}}} inputMode="decimal" placeholder="0" aria-invalid={errorField==='amount'||undefined} aria-describedby={errorField==='amount'?'add-form-error':undefined}/></div></label><label>Description<input aria-label="Description" value={description} onChange={e=>{setDescription(e.target.value);if(errorField==='description'){setError('');setErrorField('');}}} placeholder="e.g. Dinner at Toit" maxLength={200} aria-invalid={errorField==='description'||undefined} aria-describedby={errorField==='description'?'add-form-error':undefined}/></label><TagInput value={txTags} onChange={setTxTags} label="Tags (optional)"/>{auto&&<p className={'auto-hint'+(currentMatch&&!currentMatch.match?' none':'')} aria-live="polite" data-testid="auto-category-hint">{!matchText?'Type the merchant in the description to use your rules.':!currentMatch?'Checking your rules…':currentMatch.match?<><b>{ruleHint(currentMatch.match)}</b><small>Saved to Review for a one-tap approval.</small></>:noRuleMessage}</p>}{type!=='TRANSFER'&&<div className="two-col"><label>Category<select aria-label="Category" value={categoryId} onChange={e=>{setCategoryId(e.target.value);setError('');}} aria-invalid={error===noRuleMessage||undefined}>{autoAllowed&&<option value={AUTO_CATEGORY}>✦ Auto (from your rules)</option>}{relevantCategories.map(c=><option value={c.id} key={c.id}>{c.icon} {c.name}</option>)}</select></label><label>Subcategory<select aria-label="Subcategory" value={auto?'':subcategoryId} onChange={e=>setSubcategoryId(e.target.value)} disabled={auto}>{auto?<option value="">From the rule</option>:<option value="">None</option>}{!auto&&category?.subcategories.map(s=><option value={s.id} key={s.id}>{s.name}</option>)}</select></label></div>}{type==='TRANSFER'?<div className="two-col"><label>From account<select aria-label="From account" value={accountId} onChange={e=>setAccountId(e.target.value)}><option value="">Select account</option>{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name}{a.maskedId?' '+a.maskedId:''}</option>)}</select></label><label>To account<select aria-label="To account" value={transferAccountId} onChange={e=>setTransferAccountId(e.target.value)}><option value="">Select account</option>{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name}{a.maskedId?' '+a.maskedId:''}</option>)}</select></label></div>:<label>Payment account<select aria-label="Payment account" value={accountId} onChange={e=>setAccountId(e.target.value)} disabled={split&&paidBy!=='me'}><option value="">No account</option>{boot.accounts.map(a=><option value={a.id} key={a.id}>{a.name}{a.maskedId?' '+a.maskedId:''}</option>)}</select></label>}{error&&<div className="form-error" id="add-form-error" role="alert">{error}</div>}</section>
    {type==='EXPENSE'&&boot.friends.length>0&&<section className="split-card"><div className="section-head"><div><small>Shared expense</small><h2>Split with friends</h2></div><label className="switch"><input aria-label="Split with friends" type="checkbox" checked={split} onChange={e=>setSplit(e.target.checked)}/><i/></label></div>{split&&<><div className="friend-picker"><b>Who is included?</b>{boot.friends.map(friend=><label key={friend.id} className={selectedFriends.includes(friend.id)?'selected':''}><input type="checkbox" aria-label={`Include ${friend.name}`} checked={selectedFriends.includes(friend.id)} onChange={()=>toggleFriend(friend.id)}/><span className="person-avatar">{friend.name[0]}</span><span>{friend.name}</span></label>)}</div>{selectedFriends.length>0&&<><div className="split-methods"><button type="button" className={splitMode==='equal'?'active':''} onClick={()=>setSplitMode('equal')}>Split equally</button><button type="button" className={splitMode==='unequal'?'active':''} onClick={()=>setSplitMode('unequal')}>Split unequally</button></div><label className="payer-select">Who paid?<select aria-label="Who paid" value={paidBy} onChange={e=>setPaidBy(e.target.value)}><option value="me">Me</option>{selectedFriends.map(id=>{const friend=boot.friends.find(f=>f.id===id)!;return <option key={id} value={id}>{friend.name}</option>;})}</select></label>{splitMode==='equal'?<div className="split-breakdown"><SplitPerson name="Me (You)" amount={equal.me} note={paidBy==='me'?'Your share · you paid':'Your share'}/>{selectedFriends.map(id=>{const friend=boot.friends.find(f=>f.id===id)!;return <SplitPerson key={id} name={friend.name} amount={equal.friends[id]} note={paidBy===id?'They paid':'Their share'}/>;})}</div>:<div className="unequal-grid"><label>Me<input aria-label="My split amount" inputMode="decimal" value={customAmounts.me||''} onChange={e=>setCustomAmounts(current=>({...current,me:e.target.value}))}/></label>{selectedFriends.map(id=>{const friend=boot.friends.find(f=>f.id===id)!;return <label key={id}>{friend.name}<input aria-label={`Split amount for ${friend.name}`} inputMode="decimal" value={customAmounts[id]||''} onChange={e=>setCustomAmounts(current=>({...current,[id]:e.target.value}))}/></label>;})}<div className={'split-total '+(Math.abs(customTotal-total)<=0.01?'ok':'bad')}><span>Split total</span><b>{money(customTotal)} / {money(total)}</b></div></div>}</>}</>}</section>}
    <div className="save-bar"><div><small>Total</small><b>{money(parseAmount(amount)||0)}</b></div><button className="save-button" disabled={saving} type="submit">{saving?'Saving…':'Save transaction'}</button></div>
  </form>;
}
function SplitPerson({name,amount,note}:{name:string;amount:number;note:string}){return <div className="split-person"><div className="person-avatar">{name[0]}</div><div><b>{name}</b><small>{note}</small></div><strong>{money(amount)}</strong></div>;}

function normalizedPhone(phone:string){const digits=phone.replace(/\D/g,'');return digits.length===10?`91${digits}`:digits;}
function reminderText(friend:Friend){return `Hi ${friend.name}, just a reminder that ${money(Number(friend.owed||0))} is pending from our shared expenses. Please send it when convenient. — ExpensePilot`;}

function Friends({friends,receivable,payable,onChanged,onSettled,refreshKey}:{friends:Friend[];receivable:number;payable:number;onChanged:()=>void;onSettled:(toast:SettledToast)=>void;refreshKey?:unknown}){
  const [open,setOpen]=useState(false); const [name,setName]=useState(''); const [phone,setPhone]=useState(''); const [email,setEmail]=useState(''); const [saving,setSaving]=useState(false); const [error,setError]=useState(''); const [editing,setEditing]=useState<string|null>(null); const [editPhone,setEditPhone]=useState('');
  const [settling,setSettling]=useState<string|null>(null); const [historyFor,setHistoryFor]=useState<string|null>(null); const [historyKey,setHistoryKey]=useState(0);
  const settled=(friend:Friend,settlement:Settlement)=>{setSettling(null);setHistoryKey(k=>k+1);onSettled({friendId:friend.id,friendName:friend.name,settlement,message:`Recorded ${money(settlement.amount)} ${settlement.direction==='received'?`from ${friend.name}`:`to ${friend.name}`}.`});};
  const pickContact=async()=>{setError('');const contacts=(navigator as any).contacts;if(!contacts?.select){setError('Contact picker is not supported in this browser. Enter the phone number manually.');return;}try{const picked=await contacts.select(['name','tel','email'],{multiple:false});const contact=picked?.[0];if(contact){setName(contact.name?.[0]||'');setPhone(contact.tel?.[0]||'');setEmail(contact.email?.[0]||'');setOpen(true);}}catch{/* user cancelled */}};
  const add=async(e:FormEvent)=>{e.preventDefault();setError('');if(!name.trim()){setError('Friend name is required.');return;}if(email.trim()&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())){setError('Enter a valid email address, or leave it empty.');return;}if(phone.trim()&&phone.replace(/\D/g,'').length<7){setError('Enter a valid phone number, or leave it empty.');return;}setSaving(true);try{await requestJson<Friend>('/friends',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:name.trim(),phone:phone.trim()||null,email:email.trim()||null})});setName('');setPhone('');setEmail('');setOpen(false);onChanged();}catch(cause){setError(cause instanceof Error?cause.message:'Could not add friend.');}finally{setSaving(false);}};
  const savePhone=async(friend:Friend)=>{if(!editPhone.trim())return;setSaving(true);try{await requestJson<Friend>('/friends/'+encodeURIComponent(friend.id),{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({phone:editPhone.trim()})});setEditing(null);setEditPhone('');onChanged();}catch(cause){setError(cause instanceof Error?cause.message:'Could not save contact.');}finally{setSaving(false);}};
  return <div className="stack"><section className="friends-hero"><div><div className="eyebrow">Good friends share expenses</div><h1>Friends</h1><p>Split fairly and send a payment reminder when needed.</p></div><div className="friends-art">👯‍♀️🥂</div></section><div className="balance-grid"><Metric label="You are owed" amount={receivable} tone="mint"/><Metric label="You owe" amount={payable} tone="pink"/></div><div className="friend-actions"><button className="primary-wide" onClick={()=>setOpen(value=>!value)}>＋ Add friend</button><button className="contact-button" type="button" onClick={()=>void pickContact()}>☏ Pick from contacts</button></div>{error&&<div className="form-error" role="alert">{error}</div>}{open&&<form className="form-card friend-form" onSubmit={add}><label>Name<input aria-label="Friend name" value={name} onChange={e=>setName(e.target.value)} placeholder="Friend name"/></label><div className="two-col"><label>Phone<input aria-label="Friend phone" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="+91…"/></label><label>Email<input aria-label="Friend email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="Optional"/></label></div><button className="save-button" disabled={saving}>{saving?'Saving…':'Save friend'}</button></form>}<section className="friend-list">{friends.length===0?<div className="empty-cta"><p>No friends added yet. Add one to split expenses and settle up.</p>{!open&&<button type="button" className="primary-wide" onClick={()=>setOpen(true)}>＋ Add your first friend</button>}</div>:friends.map((friend,i)=>{const owed=Number(friend.owed||0);const owes=Number(friend.owes||0);const text=encodeURIComponent(reminderText(friend));const phoneDigits=friend.phone?normalizedPhone(friend.phone):'';return <article key={friend.id}><div className={'person-avatar shade'+i}>{friend.name[0]}</div><div className="friend-copy"><b>{friend.name}</b>{owed>0?<small>You are owed <span>{money(owed)}</span></small>:owes>0?<small>You owe <em>{money(owes)}</em></small>:<small>No outstanding balance</small>}{friend.phone&&<small>{friend.phone}</small>}{editing===friend.id&&<div className="inline-contact"><input aria-label={`Phone for ${friend.name}`} value={editPhone} onChange={e=>setEditPhone(e.target.value)} placeholder="+91…"/><button type="button" onClick={()=>void savePhone(friend)} disabled={saving}>Save</button></div>}{settling===friend.id&&<SettleUpForm friend={friend} onSettled={settlement=>settled(friend,settlement)} onCancel={()=>setSettling(null)}/>}{historyFor===friend.id&&<SettlementHistory friendId={friend.id} friendName={friend.name} refreshKey={`${historyKey}:${String(refreshKey)}`}/>}</div><div className="friend-reminders">{owed>0&&phoneDigits&&<><a aria-label={`Remind ${friend.name} on WhatsApp`} href={`https://wa.me/${phoneDigits}?text=${text}`} target="_blank" rel="noreferrer">WhatsApp</a><a aria-label={`Remind ${friend.name} by SMS`} href={`sms:${friend.phone}?body=${text}`}>SMS</a></>}{owed>0&&!phoneDigits&&<button type="button" onClick={()=>{setEditing(friend.id);setEditPhone(friend.phone||'');}}>Add contact</button>}{(owed>0||owes>0)&&<button type="button" className="settle-button" aria-label={`Settle up with ${friend.name}`} aria-expanded={settling===friend.id} onClick={()=>setSettling(current=>current===friend.id?null:friend.id)}>Settle up</button>}<button type="button" className="history-button" aria-label={`Settlement history with ${friend.name}`} aria-expanded={historyFor===friend.id} onClick={()=>setHistoryFor(current=>current===friend.id?null:friend.id)}>History</button></div></article>;})}</section><section className="quote-card">“Money conversations should feel simple, not stressful.” <span>🌷</span></section></div>;
}

function Categories({categories,onCreated,onRemoved,onBudgetSaved}:{categories:Category[];onRemoved?:(id:string)=>void;onCreated:(category:Category)=>void;onBudgetSaved:(categoryId:string,limit:number|null)=>void}){
  const [name,setName]=useState('');const [limit,setLimit]=useState('');const [open,setOpen]=useState(false);const [error,setError]=useState('');const [saving,setSaving]=useState(false);
  const [removing,setRemoving]=useState<Category|null>(null);const [removeBusy,setRemoveBusy]=useState(false);const [removeError,setRemoveError]=useState('');
  const remove=async()=>{if(!removing)return;setRemoveBusy(true);setRemoveError('');try{await requestJson('/categories/'+encodeURIComponent(removing.id),{method:'DELETE'});onRemoved?.(removing.id);setRemoving(null);}catch(cause){setRemoveError(cause instanceof Error?cause.message:'Could not remove this category.');}finally{setRemoveBusy(false);}};
  const create=async(e:FormEvent)=>{e.preventDefault();setError('');if(!name.trim()){setError('Enter a category name.');return;}if(categories.some(c=>c.name.trim().toLowerCase()===name.trim().toLowerCase())){setError(`You already have a category called ${name.trim()}.`);return;}if(limit&&(!Number.isFinite(parseAmount(limit))||parseAmount(limit)<=0)){setError('Monthly limit must be a positive amount.');return;}setSaving(true);try{const created=await requestJson<Category>('/categories',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:name.trim(),monthlyLimit:limit?parseAmount(limit):null,icon:'✨',kind:'expense'})});onCreated(created);setName('');setLimit('');setOpen(false);}catch(cause){setError(cause instanceof Error?cause.message:'Could not create category.');}finally{setSaving(false);}};
  return <div className="stack"><section className="page-intro compact"><div><div className="eyebrow">Make it yours</div><h1>Categories</h1><p>Create the structure that matches your life.</p></div><span className="mini-illustration">🌈</span></section><button className="primary-wide" onClick={()=>setOpen(!open)}>＋ Add category</button>{open&&<form className="form-card category-form" onSubmit={create}><label>Name<input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Family"/></label><label>Monthly limit<input value={limit} inputMode="decimal" onChange={e=>setLimit(e.target.value)} placeholder="Optional"/></label>{error&&<div className="form-error" role="alert">{error}</div>}<button className="save-button" disabled={saving}>{saving?'Creating…':'Create category'}</button></form>}<section className="category-list">{categories.length===0?<div className="mini-empty">No categories yet. Use “Add category” above to create your first one.</div>:categories.map(c=><article key={c.id}><div className="cat-icon">{c.icon||'✨'}</div><div className="category-copy"><b>{c.name}</b><small>{c.subcategories.length} subcategor{c.subcategories.length===1?'y':'ies'} {c.monthlyLimit?'· '+money(Number(c.monthlyLimit))+' a month':''}</small>{c.kind!=='income'&&<BudgetEditor categoryId={c.id} categoryName={c.name} limit={c.monthlyLimit} onSaved={limit=>onBudgetSaved(c.id,limit)}/>}{onRemoved&&<button type="button" className="link-button category-remove" aria-label={`Remove category ${c.name}`} onClick={()=>{setRemoveError('');setRemoving(c);}}>Remove</button>}</div></article>)}</section>{removing&&<ConfirmDialog title="Remove this category?" confirmLabel="Remove" danger busy={removeBusy} error={removeError} onConfirm={()=>void remove()} onCancel={()=>{if(!removeBusy){setRemoving(null);setRemoveError('');}}}><p>“{removing.name}” will no longer be offered for new or pending transactions, and merchant rules that use it are deleted. Past transactions keep it. Adding a category with the same name brings it back.</p></ConfirmDialog>}<MerchantRules/></div>;
}

// Rules are created by changing a category in Review. To edit one, delete it and recategorize a transaction again.
function MerchantRules(){
  const [rules,setRules]=useState<MerchantRule[]|null>(null);const [error,setError]=useState('');const [deleting,setDeleting]=useState<string|null>(null);const [confirmRule,setConfirmRule]=useState<MerchantRule|null>(null);
  useEffect(()=>{let active=true;requestJson<MerchantRule[]>('/merchant-rules').then(result=>{if(active)setRules(Array.isArray(result)?result:[]);}).catch(cause=>{if(active){setRules([]);setError(cause instanceof Error?cause.message:'Could not load rules.');}});return()=>{active=false;};},[]);
  const remove=async(rule:MerchantRule)=>{setDeleting(rule.id);setError('');try{await requestJson('/merchant-rules/'+encodeURIComponent(rule.id),{method:'DELETE'});setRules(current=>(current||[]).filter(item=>item.id!==rule.id));setConfirmRule(null);}catch(cause){setConfirmRule(null);setError(cause instanceof Error?cause.message:'Could not delete rule.');}finally{setDeleting(null);}};
  return <section className="merchant-rules" aria-label="Merchant rules"><div className="section-head"><div><small>Learned from your Review changes</small><h2>Merchant rules</h2></div></div><p className="merchant-rules-note">When you change a category in Review, new transactions from that merchant get the same category pre-filled. You still approve them. To change a rule, delete it and recategorize a transaction.</p>{error&&<div className="form-error" role="alert">{error}</div>}{rules===null?<SkeletonLines count={2} label="Loading rules"/>:rules.length===0?<div className="mini-empty">No rules yet. Change a category in Review to create one.</div>:<ul className="merchant-rule-list">{rules.map(rule=><li key={rule.id}><div><b>{rule.merchantName}</b><small>→ {rule.category.icon?rule.category.icon+' ':''}{rule.category.name}{rule.subcategory?` › ${rule.subcategory.name}`:''}</small></div><button type="button" aria-label={`Delete rule for ${rule.merchantName}`} disabled={deleting===rule.id} onClick={()=>setConfirmRule(rule)}>{deleting===rule.id?'Deleting…':'Delete'}</button></li>)}</ul>}{confirmRule&&<ConfirmDialog title={`Delete the ${confirmRule.merchantName} rule?`} confirmLabel="Delete rule" danger busy={deleting===confirmRule.id} onConfirm={()=>void remove(confirmRule)} onCancel={()=>setConfirmRule(null)}><p>New {confirmRule.merchantName} transactions will no longer be pre-filled with {confirmRule.category.name}. Existing transactions keep their categories.</p></ConfirmDialog>}</section>;
}

function titleCase(value:string){return value.toLowerCase().replaceAll('_',' ').replace(/\b\w/g,c=>c.toUpperCase());}
function transactionTone(type:string){if(type==='INCOME'||type==='REFUND')return 'tx-green';if(type==='INVESTMENT')return 'tx-purple';if(type==='TRANSFER')return 'tx-blue';return 'tx-pink';}
function transactionEmoji(type:string,icon?:string){if(type==='TRANSFER')return '↔️';if(icon)return icon;if(type==='INCOME')return '💰';if(type==='INVESTMENT')return '📈';if(type==='REFUND')return '↩️';return '💳';}
function merchantEmoji(name?:string){const n=(name||'').toLowerCase();if(n.includes('swiggy')||n.includes('zomato'))return '🍜';if(n.includes('amazon'))return '📦';if(n.includes('uber'))return '🚕';return '💳';}

export default App;
