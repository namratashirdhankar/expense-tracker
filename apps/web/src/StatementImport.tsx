// CSV statement import: Upload -> Map columns -> Preview -> Import. Parsing, duplicate checks and the import itself run
// in the Worker (statement-import.ts) so the preview always matches what gets imported.
import { ChangeEvent, DragEvent, useId, useMemo, useRef, useState } from 'react';
import { dateLabel, jsonInit, money, requestJson } from './lib';
import './statement-import.css';

type Field = 'date'|'description'|'debit'|'credit'|'amount'|'type'|'balance';
type Mapping = Partial<Record<Field, number|null>>;
type DateFormat = 'dmy'|'mdy'|'ymd'|'dmony';
type AmountSign = 'negative-is-expense'|'positive-is-expense';
export type StatementRow = {
  line:number; date:string|null; description:string; merchant:string; amount:number|null; type:'EXPENSE'|'INCOME'|null; balance:number|null;
  status:'ready'|'duplicate'|'error'; error?:string;
  duplicateOf?:{ id:string; description:string; merchant:string|null; occurredAt:string; amount:number; source:string };
};
export type Preview = {
  fileName:string; headers:string[]; mapping:Mapping; detected:{mapping:Mapping;dateFormat:DateFormat}; dateFormat:DateFormat; amountSign:AmountSign;
  missing:string[]; messages:string[]; sample:string[][]; rows:StatementRow[];
  summary:{ total:number; ready:number; duplicates:number; errors:number; skipped:number };
};
export type ImportResult = { imported:number; skippedDuplicates:number; skippedErrors:number; excluded:number };
type Account = { id:string; name:string; maskedId?:string };

export const MAX_FILE_BYTES = 1_000_000;
const STEPS = ['Upload','Map columns','Preview','Import'] as const;
const FIELD_LABELS:{field:Field;label:string;help:string;required?:boolean}[] = [
  { field:'date', label:'Date', help:'When the transaction happened', required:true },
  { field:'description', label:'Description / narration', help:'Merchant or narration text', required:true },
  { field:'debit', label:'Debit (money out)', help:'Withdrawals, purchases' },
  { field:'credit', label:'Credit (money in)', help:'Deposits, refunds, salary' },
  { field:'amount', label:'Amount (single column)', help:'Use when there is one amount column' },
  { field:'type', label:'Dr / Cr column', help:'Says whether the amount is a debit or credit' },
  { field:'balance', label:'Balance', help:'Optional, shown in the preview only' },
];
const DATE_FORMAT_LABELS:Record<DateFormat,string> = { dmy:'dd/mm/yyyy', mdy:'mm/dd/yyyy', ymd:'yyyy-mm-dd', dmony:'dd-MMM-yy (05-Nov-26)' };
const PREVIEW_LIMIT = 300;

async function readFileText(file:File):Promise<string>{
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve,reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result||'')); reader.onerror = () => reject(new Error('Could not read this file.')); reader.readAsText(file); });
}

function Stepper({step}:{step:number}){
  return <ol className="import-steps" aria-label="Import steps">{STEPS.map((label,i)=><li key={label} className={i<step?'done':i===step?'current':''} aria-current={i===step?'step':undefined}><span aria-hidden="true">{i<step?'✓':i+1}</span>{label}</li>)}</ol>;
}

export default function StatementImport({accounts,onBack,onImported,onOpenReview}:{accounts:Account[];onBack:()=>void;onImported:(result:ImportResult)=>void;onOpenReview:()=>void}){
  const [step,setStep] = useState(0);
  const [fileName,setFileName] = useState(''); const [csv,setCsv] = useState('');
  const [preview,setPreview] = useState<Preview|null>(null);
  const [mapping,setMapping] = useState<Mapping>({}); const [dateFormat,setDateFormat] = useState<DateFormat|''>(''); const [amountSign,setAmountSign] = useState<AmountSign>('negative-is-expense');
  const [accountId,setAccountId] = useState('');
  const [includeDuplicates,setIncludeDuplicates] = useState<Set<number>>(new Set()); const [excluded,setExcluded] = useState<Set<number>>(new Set());
  const [busy,setBusy] = useState<''|'reading'|'checking'|'importing'>(''); const [error,setError] = useState(''); const [dragging,setDragging] = useState(false);
  const [result,setResult] = useState<ImportResult|null>(null);
  // One id per checked preview: a retried or double-clicked import of it is applied once by the server.
  const [importId,setImportId] = useState('');
  const fileInputId = useId(); const fileRef = useRef<HTMLInputElement>(null);

  const reset = () => { setStep(0); setFileName(''); setCsv(''); setPreview(null); setMapping({}); setDateFormat(''); setIncludeDuplicates(new Set()); setExcluded(new Set()); setResult(null); setError(''); if (fileRef.current) fileRef.current.value = ''; };

  const runPreview = async (text:string, name:string, options:{mapping?:Mapping;dateFormat?:DateFormat|'';amountSign?:AmountSign} = {}) => {
    const body:any = { csv:text, fileName:name };
    if (options.mapping) body.mapping = options.mapping;
    if (options.dateFormat) body.dateFormat = options.dateFormat;
    if (options.amountSign) body.amountSign = options.amountSign;
    return requestJson<Preview>('/import/statement/preview', jsonInit('POST', body));
  };

  const chooseFile = async (file:File|undefined|null) => {
    setError('');
    if (!file) return;
    if (!/\.(csv|txt)$/i.test(file.name) && !/csv|text\/plain/i.test(file.type)) { setError('Please choose a .csv file. In your bank’s website, download the statement as CSV (or “Excel/CSV”).'); return; }
    if (file.size > MAX_FILE_BYTES) { setError('This file is over 1 MB. Download a shorter date range (for example one month) and try again.'); return; }
    if (file.size === 0) { setError('This file is empty. Download the statement again and upload it.'); return; }
    setBusy('reading');
    try {
      const text = await readFileText(file);
      const result = await runPreview(text, file.name);
      setFileName(file.name); setCsv(text); setPreview(result);
      setMapping(result.mapping || {}); setDateFormat(result.dateFormat); setAmountSign(result.amountSign || 'negative-is-expense');
      setStep(1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'We couldn’t read this file.'); }
    finally { setBusy(''); }
  };

  const onDrop = (event:DragEvent<HTMLLabelElement>) => { event.preventDefault(); setDragging(false); void chooseFile(event.dataTransfer.files?.[0]); };

  const setField = (field:Field, value:string) => setMapping(current => {
    const next:Mapping = {...current};
    const index = value === '' ? null : Number(value);
    // A column can only be used once: picking it for this field frees it elsewhere.
    if (index != null) for (const key of Object.keys(next) as Field[]) if (next[key] === index) next[key] = null;
    next[field] = index;
    return next;
  });
  const localMissing = useMemo(() => {
    const missing:string[] = [];
    if (mapping.date == null) missing.push('Pick the column with the transaction date.');
    if (mapping.description == null) missing.push('Pick the column with the description or narration.');
    if (mapping.debit == null && mapping.credit == null && mapping.amount == null) missing.push('Pick the Debit and Credit columns, or a single Amount column.');
    return missing;
  }, [mapping]);

  const checkRows = async () => {
    if (localMissing.length) { setError(localMissing[0]); return; }
    setBusy('checking'); setError('');
    try {
      const result = await runPreview(csv, fileName, { mapping, dateFormat, amountSign });
      setPreview(result); setImportId(crypto.randomUUID());
      if (result.missing?.length) { setError(result.messages[0] || 'Some required columns are missing.'); return; }
      setIncludeDuplicates(new Set()); setExcluded(new Set());
      setStep(2);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not check these rows.'); }
    finally { setBusy(''); }
  };

  const rows = preview?.rows || [];
  const toImport = rows.filter(row => !excluded.has(row.line) && (row.status === 'ready' || (row.status === 'duplicate' && includeDuplicates.has(row.line))));
  const toggleSet = (set:Set<number>, line:number) => { const next = new Set(set); if (next.has(line)) next.delete(line); else next.add(line); return next; };

  const runImport = async () => {
    if (!toImport.length) { setError('Choose at least one row to import.'); return; }
    setBusy('importing'); setError(''); setStep(3);
    try {
      const outcome = await requestJson<ImportResult>('/import/statement/commit', jsonInit('POST', {
        csv, fileName, mapping, dateFormat, amountSign, accountId:accountId || null, importId,
        includeDuplicateLines:[...includeDuplicates], excludeLines:[...excluded],
      }));
      setResult(outcome); onImported(outcome);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The import did not finish. Nothing was lost — try again.'); setStep(2); }
    finally { setBusy(''); }
  };

  const sampleValue = (index:number|null|undefined) => {
    if (index == null || !preview) return '';
    const value = preview.sample.map(row => row[index]).find(cell => cell && cell.trim());
    return value ? value.slice(0, 40) : '';
  };
  const singleAmount = mapping.amount != null && mapping.debit == null && mapping.credit == null && mapping.type == null;
  const autoMatched = preview && !preview.missing.length && step === 1;

  return <div className="stack statement-import">
    <section className="page-intro compact"><div><div className="eyebrow">Bank or card statement</div><h1>Import CSV</h1><p>Rows go to your Review Inbox so you can check them before they count.</p></div><span className="mini-illustration">📄✨</span></section>
    <Stepper step={result ? 4 : step}/>
    {error && <div className="form-error import-error" role="alert">{error}</div>}

    {step === 0 && <section className="form-card import-card">
      <label htmlFor={fileInputId} className={'drop-zone'+(dragging?' dragging':'')} onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
        <span className="drop-icon" aria-hidden="true">⇪</span>
        <b>{busy === 'reading' ? 'Reading your statement…' : 'Choose a CSV file'}</b>
        <small>or drag it here · up to 1 MB / 2,000 rows</small>
        <input id={fileInputId} ref={fileRef} type="file" accept=".csv,text/csv,.txt" aria-label="Statement CSV file" disabled={busy === 'reading'} onChange={(event:ChangeEvent<HTMLInputElement>) => { const file = event.target.files?.[0]; event.target.value = ''; /* the same file can be chosen again after a failure */ void chooseFile(file); }}/>
      </label>
      {busy === 'reading' && <div className="import-progress" role="status"><span className="spinner" aria-hidden="true"/>Reading your statement…</div>}
      <ul className="import-tips"><li>Works with most bank and credit card CSV exports (HDFC, ICICI, SBI, Axis, Kotak…).</li><li>We look for date, narration, debit/credit or amount columns — you can fix the match next.</li><li>Rows that look like ones you already have (from Gmail or added by hand) are flagged.</li></ul>
      <button type="button" className="link-button" onClick={onBack}>← Back</button>
    </section>}

    {step === 1 && preview && <section className="form-card import-card">
      <div className="import-file"><span aria-hidden="true">📄</span><div><b>{fileName}</b><small>{preview.headers.length} columns found</small></div><button type="button" className="link-button" onClick={reset}>Change file</button></div>
      {autoMatched ? <p className="import-note ok">✓ We matched your columns automatically. Check them, then preview.</p>
        : preview.messages.map(message => <p key={message} className="import-note warn">{message}</p>)}
      <div className="mapping-grid">{FIELD_LABELS.map(({field,label,help,required}) => {
        const value = mapping[field];
        const example = sampleValue(value);
        const missing = required && value == null;
        return <label key={field} className={'mapping-field'+(missing?' missing':'')}>
          <span>{label}{required && <i aria-hidden="true"> *</i>}</span>
          <select aria-label={`${label} column`} value={value == null ? '' : String(value)} onChange={event => setField(field, event.target.value)} aria-invalid={missing || undefined}>
            <option value="">{required ? 'Choose a column…' : 'Not in this file'}</option>
            {preview.headers.map((header,i) => <option key={i} value={i}>{header}</option>)}
          </select>
          <small>{example ? <>e.g. <q>{example}</q></> : help}</small>
        </label>;
      })}</div>
      <div className="two-col">
        <label>Date format<select aria-label="Date format" value={dateFormat} onChange={event => setDateFormat(event.target.value as DateFormat)}>
          {(Object.keys(DATE_FORMAT_LABELS) as DateFormat[]).map(format => <option key={format} value={format}>{DATE_FORMAT_LABELS[format]}{preview.detected.dateFormat === format ? ' (detected)' : ''}</option>)}
        </select></label>
        <label>Payment account<select aria-label="Import into account" value={accountId} onChange={event => setAccountId(event.target.value)}><option value="">No account</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}{account.maskedId ? ' ' + account.maskedId : ''}</option>)}</select></label>
      </div>
      {singleAmount && <fieldset className="sign-choice"><legend>In the Amount column, money spent is…</legend>
        <label><input type="radio" name="amount-sign" checked={amountSign === 'negative-is-expense'} onChange={() => setAmountSign('negative-is-expense')}/> Negative (−500)</label>
        <label><input type="radio" name="amount-sign" checked={amountSign === 'positive-is-expense'} onChange={() => setAmountSign('positive-is-expense')}/> Positive (500) — e.g. credit cards</label>
      </fieldset>}
      <div className="import-actions"><button type="button" className="secondary" onClick={reset}>Back</button><button type="button" className="primary-wide" onClick={() => void checkRows()} disabled={busy === 'checking'}>{busy === 'checking' ? 'Checking rows…' : 'Preview rows →'}</button></div>
    </section>}

    {step >= 2 && !result && preview && <section className="form-card import-card">
      <div className="import-summary" aria-live="polite">
        <span className="pill ok"><b>{preview.summary.ready}</b> ready</span>
        <span className="pill dup"><b>{preview.summary.duplicates}</b> possible duplicate{preview.summary.duplicates === 1 ? '' : 's'}</span>
        {preview.summary.errors > 0 && <span className="pill err"><b>{preview.summary.errors}</b> can’t import</span>}
        {preview.summary.skipped > 0 && <span className="pill"><b>{preview.summary.skipped}</b> non-transaction line{preview.summary.skipped === 1 ? '' : 's'} skipped</span>}
      </div>
      {rows.length === 0 ? <div className="empty">🧐<h3>No transactions found</h3><p>We couldn’t find any rows with an amount. Check the column choices.</p><button type="button" className="primary-wide" onClick={() => setStep(1)}>Change columns</button></div>
        : <ul className="import-rows" aria-label="Rows to import">{rows.slice(0, PREVIEW_LIMIT).map(row => {
          const included = toImport.includes(row);
          const checkboxLabel = row.status === 'duplicate' ? 'Include anyway' : 'Import';
          return <li key={row.line} className={'import-row '+row.status+(included?' included':'')}>
            <div className="import-row-main">
              <b title={row.description}>{row.merchant || row.description || '—'}</b>
              <strong className={row.type === 'INCOME' ? 'amount-in' : 'amount-out'}>{row.amount == null ? '—' : `${row.type === 'INCOME' ? '+' : '-'}${money(row.amount)}`}</strong>
            </div>
            <small className="import-row-meta">Row {row.line} · {row.date ? dateLabel(row.date + 'T12:00:00Z') : 'No date'}{row.description && row.description !== row.merchant ? ` · ${row.description}` : ''}</small>
            {row.status === 'duplicate' && row.duplicateOf && <p className="import-row-note dup">⚠︎ Looks like “{row.duplicateOf.merchant || row.duplicateOf.description}” on {dateLabel(row.duplicateOf.occurredAt)} ({money(row.duplicateOf.amount)}, {row.duplicateOf.source}). Skipped unless you include it.</p>}
            {row.status === 'error' && <p className="import-row-note err">✕ {row.error}</p>}
            {row.status !== 'error' && <label className="import-toggle"><input type="checkbox" checked={included} disabled={busy === 'importing'}
              onChange={() => row.status === 'duplicate' ? setIncludeDuplicates(current => toggleSet(current, row.line)) : setExcluded(current => toggleSet(current, row.line))}
              aria-label={`${checkboxLabel}: row ${row.line}, ${row.merchant || row.description}`}/> {checkboxLabel}</label>}
          </li>;
        })}</ul>}
      {rows.length > PREVIEW_LIMIT && <p className="muted import-note">Showing the first {PREVIEW_LIMIT} of {rows.length} rows. The rest are imported as marked (duplicates skipped).</p>}
      {busy === 'importing' && <div className="import-progress" role="status"><span className="spinner" aria-hidden="true"/>Importing {toImport.length} transaction{toImport.length === 1 ? '' : 's'}…</div>}
      <div className="import-actions sticky"><button type="button" className="secondary" onClick={() => { setStep(1); setError(''); }} disabled={busy === 'importing'}>Back</button><button type="button" className="primary-wide" onClick={() => void runImport()} disabled={busy === 'importing' || toImport.length === 0}>{busy === 'importing' ? 'Importing…' : `Import ${toImport.length} to Review →`}</button></div>
    </section>}

    {result && <section className="form-card import-card import-done" role="status">
      <div className="done-icon" aria-hidden="true">🎉</div>
      <h2>{result.imported} transaction{result.imported === 1 ? '' : 's'} added to Review</h2>
      <p>{[result.skippedDuplicates ? `${result.skippedDuplicates} duplicate${result.skippedDuplicates === 1 ? '' : 's'} skipped` : '', result.skippedErrors ? `${result.skippedErrors} unreadable row${result.skippedErrors === 1 ? '' : 's'} skipped` : '', result.excluded ? `${result.excluded} left out by you` : ''].filter(Boolean).join(' · ') || 'Approve them in the Review Inbox to count them in your totals.'}</p>
      <div className="import-actions"><button type="button" className="secondary" onClick={reset}>Import another file</button><button type="button" className="primary-wide" onClick={onOpenReview}>Open Review Inbox →</button></div>
    </section>}
  </div>;
}
