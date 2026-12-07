// Tags (#goa-trip): a small shared store plus the chip input, per-transaction editor, filter and Home summary.
import { KeyboardEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { jsonInit, money, requestJson } from './lib';
import './tags.css';

export type Tag = { id:string; name:string; count:number };
type TagState = { tags:Tag[]; assignments:Record<string,string[]>; loaded:boolean; error:string };

export const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 32;

/** Mirrors the Worker's normalizeTagName: "#Goa Trip" -> "goa-trip". */
export function normalizeTag(raw:string){
  return raw.normalize('NFKC').trim().replace(/^#+/,'').toLowerCase().replace(/[\s_]+/g,'-').replace(/[^\p{L}\p{N}-]+/gu,'').replace(/-{2,}/g,'-').replace(/^-+|-+$/g,'').slice(0,MAX_TAG_LENGTH).replace(/-+$/g,'');
}

// ---------------------------------------------------------------------------------------------------------------
// Store: one copy of the user's tags and assignments shared by every component.

let state:TagState = { tags:[], assignments:{}, loaded:false, error:'' };
let inflight:Promise<void>|null = null;
let version = 0; // bumped by every local change: older loads must not overwrite it
const listeners = new Set<()=>void>();
const emit = (next:Partial<TagState>) => { state = {...state,...next}; listeners.forEach(listener => listener()); };
const subscribe = (listener:()=>void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function loadTags(force = false){
  if (inflight && !force) return inflight;
  const started = version;
  const request:Promise<void> = requestJson<{tags?:Tag[];assignments?:Record<string,string[]>}>('/tags')
    .then(result => { if (started === version) emit({ tags:Array.isArray(result?.tags)?result.tags:[], assignments:result?.assignments&&typeof result.assignments==='object'?result.assignments:{}, loaded:true, error:'' }); })
    .catch(cause => { if (started === version) emit({ loaded:true, error:cause instanceof Error?cause.message:'Could not load tags.' }); })
    .finally(() => { if (inflight === request) inflight = null; });
  inflight = request;
  return request;
}

/** Test helper: forget everything (each test renders a fresh app). */
export function resetTagStore(){ state = { tags:[], assignments:{}, loaded:false, error:'' }; inflight = null; lastRefreshKey = undefined; version++; listeners.forEach(listener => listener()); }

function recount(assignments:Record<string,string[]>, tags:Tag[]){
  const counts = new Map<string,number>();
  for (const list of Object.values(assignments)) for (const name of list) counts.set(name,(counts.get(name)||0)+1);
  const known = new Set(tags.map(tag => tag.name));
  const extra = [...counts.keys()].filter(name => !known.has(name)).map(name => ({ id:`new:${name}`, name, count:0 }));
  return [...tags,...extra].map(tag => ({...tag,count:counts.get(tag.name)||0})).sort((a,b)=>a.name.localeCompare(b.name));
}

/** Replaces a transaction's tags (optimistic; rolls back and rethrows on failure). */
export async function saveTransactionTags(transactionId:string, tags:string[]){
  const previous = state;
  const assignments = {...state.assignments};
  if (tags.length) assignments[transactionId] = [...tags].sort(); else delete assignments[transactionId];
  version++;
  emit({ assignments, tags:recount(assignments,state.tags) });
  try {
    await requestJson('/transactions/'+encodeURIComponent(transactionId)+'/tags', jsonInit('PUT',{ tags }));
    void loadTags(true);
  } catch (cause) {
    version++;
    emit({ assignments:previous.assignments, tags:previous.tags });
    throw cause;
  }
}

/** Loads once, then again only when refreshKey changes (not every time a component mounts, e.g. on each page). */
let lastRefreshKey:unknown = undefined;
export function useTags(refreshKey?:unknown){
  const snapshot = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    if (refreshKey === undefined) { if (!state.loaded) void loadTags(); return; }
    if (refreshKey === lastRefreshKey && state.loaded) return;
    lastRefreshKey = refreshKey; void loadTags(state.loaded);
  }, [refreshKey]);
  return snapshot;
}

// ---------------------------------------------------------------------------------------------------------------
// UI

export function TagChips({tags,onSelect}:{tags:string[];onSelect?:(tag:string)=>void}){
  if (!tags.length) return null;
  return <ul className="tag-chips" aria-label="Tags">{tags.map(tag=><li key={tag}>{onSelect?<button type="button" className="tag-chip" onClick={()=>onSelect(tag)} aria-label={`Show transactions tagged ${tag}`}>#{tag}</button>:<span className="tag-chip">#{tag}</span>}</li>)}</ul>;
}

/** Chip input with autocomplete of existing tags. Enter, comma or Tab adds; Backspace on an empty field removes the last. */
export function TagInput({value,onChange,label='Tags',suggestions,disabled=false,autoFocus=false,onSubmit}:{value:string[];onChange:(tags:string[])=>void;label?:string;suggestions?:string[];disabled?:boolean;autoFocus?:boolean;onSubmit?:()=>void}){
  const { tags } = useTags();
  const [text,setText] = useState(''); const [active,setActive] = useState(-1); const [open,setOpen] = useState(false); const [hint,setHint] = useState('');
  const inputId = useId(); const listId = useId(); const hintId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const pool = suggestions ?? tags.map(tag => tag.name);
  const query = normalizeTag(text);
  const options = useMemo(() => pool.filter(name => !value.includes(name) && (!query || name.includes(query)))
    .sort((a,b) => Number(b.startsWith(query)) - Number(a.startsWith(query)) || a.localeCompare(b)).slice(0,6), [pool,value,query]);
  const full = value.length >= MAX_TAGS;

  const add = (raw:string) => {
    const name = normalizeTag(raw);
    if (!name) { if (raw.trim()) setHint('Use letters, numbers or dashes, like goa-trip.'); return false; }
    if (value.includes(name)) { setText(''); return true; }
    if (full) { setHint(`You can add up to ${MAX_TAGS} tags.`); return false; }
    onChange([...value, name]); setText(''); setActive(-1); setHint('');
    return true;
  };
  const remove = (name:string) => { onChange(value.filter(tag => tag !== name)); inputRef.current?.focus(); };

  const onKeyDown = (event:KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' && options.length) { event.preventDefault(); setOpen(true); setActive(current => (current + 1) % options.length); return; }
    if (event.key === 'ArrowUp' && options.length) { event.preventDefault(); setOpen(true); setActive(current => current <= 0 ? options.length - 1 : current - 1); return; }
    if (event.key === 'Escape') { if (open) { event.preventDefault(); setOpen(false); setActive(-1); } return; }
    if (event.key === 'Enter' || event.key === ',' || (event.key === 'Tab' && text.trim())) {
      const choice = open && active >= 0 ? options[active] : text;
      if (!choice.trim()) { if (event.key === 'Enter' && onSubmit) { event.preventDefault(); onSubmit(); } return; }
      // Tab only stays in the field when it actually added a tag; otherwise focus moves on as usual.
      if (event.key === 'Tab') { if (add(choice)) event.preventDefault(); return; }
      event.preventDefault(); add(choice); return;
    }
    if (event.key === 'Backspace' && !text && value.length) { event.preventDefault(); onChange(value.slice(0,-1)); }
  };

  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, [autoFocus]);
  const showList = open && !disabled && options.length > 0 && (query.length > 0 || active >= 0);

  return <div className="tag-input-wrap">
    <label htmlFor={inputId} className="tag-input-label">{label}</label>
    <div className={'tag-input'+(disabled?' disabled':'')} onClick={() => inputRef.current?.focus()}>
      {value.map(tag => <span className="tag-chip editable" key={tag}>#{tag}<button type="button" aria-label={`Remove tag ${tag}`} onClick={event => { event.stopPropagation(); remove(tag); }} disabled={disabled}>×</button></span>)}
      <input id={inputId} ref={inputRef} value={text} disabled={disabled||full} placeholder={full?'Tag limit reached':value.length?'Add another':'e.g. goa-trip'}
        role="combobox" aria-autocomplete="list" aria-expanded={showList} aria-controls={listId} aria-describedby={hintId}
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        onChange={event => { const next = event.target.value; if (/[,]$/.test(next)) { add(next.slice(0,-1)); return; } setText(next); setOpen(true); setActive(-1); setHint(''); }}
        onKeyDown={onKeyDown} onBlur={() => { window.setTimeout(() => setOpen(false), 120); if (text.trim()) add(text); }} onFocus={() => setOpen(true)}
        maxLength={40} autoComplete="off" spellCheck={false}/>
    </div>
    {showList && <ul className="tag-options" role="listbox" id={listId} aria-label="Existing tags">{options.map((option,i) => <li key={option} id={`${listId}-${i}`} role="option" aria-selected={i===active} className={i===active?'active':''} onMouseDown={event => { event.preventDefault(); add(option); }}>#{option}</li>)}</ul>}
    <small id={hintId} className={'tag-hint'+(hint?' error':'')} aria-live="polite">{hint || 'Press Enter or comma to add. Tags group spends, like a trip or project.'}</small>
  </div>;
}

/** Shows a transaction's tags with an inline editor. Saves to the Worker; errors stay inline. */
export function TransactionTagEditor({transactionId,compact=false,onSelectTag}:{transactionId:string;compact?:boolean;onSelectTag?:(tag:string)=>void}){
  const { assignments } = useTags();
  const current = assignments[transactionId] || [];
  const [editing,setEditing] = useState(false); const [draft,setDraft] = useState<string[]>(current); const [saving,setSaving] = useState(false); const [error,setError] = useState('');
  const start = () => { setDraft(current); setError(''); setEditing(true); };
  const save = async () => {
    setSaving(true); setError('');
    try { await saveTransactionTags(transactionId, draft); setEditing(false); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save tags.'); }
    finally { setSaving(false); }
  };
  if (!editing) return <div className={'tx-tags'+(compact?' compact':'')}>
    <TagChips tags={current} onSelect={onSelectTag}/>
    <button type="button" className="tag-edit-button" onClick={start}>{current.length?'Edit tags':'＋ Add tag'}</button>
  </div>;
  return <div className="tx-tags editing" onKeyDown={event => { if (event.key === 'Escape' && !saving) { event.stopPropagation(); setEditing(false); } }}>
    <TagInput value={draft} onChange={setDraft} disabled={saving} autoFocus onSubmit={() => void save()}/>
    {error && <small className="inline-error" role="alert">{error}</small>}
    <div className="tag-edit-actions"><button type="button" className="tag-save" onClick={() => void save()} disabled={saving}>{saving?'Saving…':'Save tags'}</button><button type="button" onClick={() => setEditing(false)} disabled={saving}>Cancel</button></div>
  </div>;
}

/** Tag filter for the transaction list. Renders nothing until the user has tags. */
export function TagFilter({value,onChange}:{value:string;onChange:(tag:string)=>void}){
  const { tags } = useTags();
  const used = tags.filter(tag => tag.count > 0 || tag.name === value);
  if (!used.length) return null;
  return <select aria-label="Filter by tag" className="transaction-sort tag-filter" value={value} onChange={event => onChange(event.target.value)}>
    <option value="">All tags</option>
    {used.map(tag => <option key={tag.name} value={tag.name}>#{tag.name} ({tag.count})</option>)}
  </select>;
}

type TagSummary = { tag:string; count:number; pending:number; expenses:number; income:number; investments:number; byCategory:{categoryId:string|null;name:string;icon:string|null;amount:number}[] };

/** Home card: pick a tag to see what it adds up to (approved spends; your share of splits). */
export function TagSpending({refreshKey,onShowTransactions}:{refreshKey?:unknown;onShowTransactions?:(tag:string)=>void}){
  const { tags, loaded } = useTags(refreshKey);
  const used = tags.filter(tag => tag.count > 0).sort((a,b) => b.count - a.count || a.name.localeCompare(b.name));
  const [selected,setSelected] = useState(''); const [summary,setSummary] = useState<TagSummary|null>(null); const [error,setError] = useState(''); const [loading,setLoading] = useState(false);
  const chosen = selected && used.some(tag => tag.name === selected) ? selected : '';
  useEffect(() => {
    if (!chosen) { setSummary(null); return; }
    let cancelled = false; setLoading(true); setError('');
    requestJson<TagSummary>('/tags/summary?tag='+encodeURIComponent(chosen))
      .then(result => { if (!cancelled) setSummary(result); })
      .catch(cause => { if (!cancelled) setError(cause instanceof Error ? cause.message : 'Could not load this tag.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [chosen, refreshKey]);
  if (!loaded) return null;
  return <section className="budget-card tag-spending" aria-labelledby="tag-spending-title">
    <div className="section-head"><div><small>Trips, projects, events</small><h2 id="tag-spending-title">Spending by tag</h2></div></div>
    {!used.length ? <p className="muted tag-empty">Add a tag like <b>#goa-trip</b> to an expense (on the Add form or in Review) to see its total here.</p> : <>
      <div className="tag-picker" role="group" aria-label="Choose a tag">{used.slice(0,12).map(tag => <button type="button" key={tag.name} className={'tag-chip'+(chosen===tag.name?' selected':'')} aria-pressed={chosen===tag.name} onClick={() => setSelected(current => current === tag.name ? '' : tag.name)}>#{tag.name} <small>{tag.count}</small></button>)}</div>
      {!chosen && <p className="muted tag-empty">Pick a tag to see what it adds up to.</p>}
      {chosen && loading && !summary && <p className="muted" role="status">Adding up #{chosen}…</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {chosen && summary && summary.tag === chosen && <div className="tag-summary" aria-live="polite">
        <div className="tag-summary-total"><small>Spent on #{summary.tag}</small><b>{money(summary.expenses)}</b><span>{summary.count} transaction{summary.count===1?'':'s'}{summary.pending?` · ${summary.pending} waiting in Review`:''}{summary.income?` · ${money(summary.income)} received`:''}</span></div>
        {summary.byCategory.length > 0 && <ul className="tag-breakdown">{summary.byCategory.map(c => <li key={c.categoryId||'none'}><span>{c.icon||'✨'} {c.name}</span><b>{money(c.amount)}</b></li>)}</ul>}
        {onShowTransactions && <button type="button" className="link-button" onClick={() => onShowTransactions(summary.tag)}>See #{summary.tag} transactions →</button>}
      </div>}
    </>}
  </section>;
}
