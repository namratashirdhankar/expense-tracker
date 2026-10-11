import { FormEvent, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const money = (value:number) => new Intl.NumberFormat('en-IN', {
  style:'currency', currency:'INR', maximumFractionDigits:0,
}).format(value);

type LimitResponse = { monthlySpendingLimit?: number | null; error?: string };

export default function MonthlySpendingLimit() {
  const [target, setTarget] = useState<Element | null>(null);
  const [current, setCurrent] = useState<number | null>(null);
  const [value, setValue] = useState('');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const attach = () => {
      const node = document.querySelector('.month-card .budget');
      if (node) setTarget(node);
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(document.body, { childList:true, subtree:true });
    return () => observer.disconnect();
  }, []);

  const load = async () => {
    setLoading(true);
    try {
      const response = await fetch('/settings/monthly-spending-limit', {
        cache: 'no-store',
        headers: { 'cache-control': 'no-cache' },
      });
      const body = await response.json().catch(() => ({})) as LimitResponse;
      if (!response.ok) throw new Error(body.error || 'Could not load monthly limit');

      if (body.monthlySpendingLimit != null) {
        const limit = Number(body.monthlySpendingLimit);
        setCurrent(limit);
        setValue(String(limit));
      } else {
        setCurrent(null);
        setValue('');
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not load monthly limit');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const save = async (event:FormEvent) => {
    event.preventDefault();
    const limit = Number(value);
    if (!Number.isFinite(limit) || limit <= 0) {
      setMessage('Enter a valid amount.');
      return;
    }

    setSaving(true);
    setMessage('');
    try {
      const response = await fetch('/settings/monthly-spending-limit', {
        method:'PATCH',
        headers:{
          'content-type':'application/json',
          'cache-control':'no-cache',
        },
        body:JSON.stringify({ monthlySpendingLimit: limit }),
      });
      const body = await response.json().catch(() => ({})) as LimitResponse;
      if (!response.ok) throw new Error(body.error || 'Could not save limit');

      // Read it back from D1 before showing success. This prevents the UI from
      // looking saved when the value was not actually persisted.
      const verifyResponse = await fetch('/settings/monthly-spending-limit?verify=' + Date.now(), {
        cache:'no-store',
        headers:{'cache-control':'no-cache'},
      });
      const verified = await verifyResponse.json().catch(() => ({})) as LimitResponse;
      if (!verifyResponse.ok) throw new Error(verified.error || 'Could not verify saved limit');

      const persisted = Number(verified.monthlySpendingLimit);
      if (!Number.isFinite(persisted) || persisted !== limit) {
        throw new Error('Monthly limit was not saved. Please try again.');
      }

      setCurrent(persisted);
      setValue(String(persisted));
      setEditing(false);
      setMessage('Monthly limit saved.');

      // Refresh the dashboard values after persistence is confirmed.
      window.setTimeout(() => window.location.reload(), 400);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save limit');
    } finally {
      setSaving(false);
    }
  };

  if (!target) return null;

  return createPortal(
    <div style={{marginTop:12, borderTop:'1px solid rgba(255,255,255,.18)', paddingTop:10}}>
      {!editing ? (
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',gap:10}}>
          <div>
            <small style={{display:'block',opacity:.8}}>Monthly spending limit</small>
            <b>{loading ? 'Loading…' : current == null ? 'Not set' : money(current)}</b>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => { setEditing(true); setMessage(''); }}
            style={{border:'1px solid rgba(255,255,255,.35)',background:'rgba(255,255,255,.12)',color:'inherit',borderRadius:999,padding:'7px 11px',fontWeight:800,cursor:loading?'wait':'pointer',opacity:loading?.65:1}}
          >
            {current == null ? 'Set limit' : 'Edit limit'}
          </button>
        </div>
      ) : (
        <form onSubmit={save} style={{display:'flex',alignItems:'end',gap:8,flexWrap:'wrap'}}>
          <label style={{flex:'1 1 130px'}}>
            <small style={{display:'block',marginBottom:4}}>Monthly spending limit</small>
            <div style={{display:'flex',alignItems:'center',background:'white',borderRadius:10,padding:'7px 9px',color:'#173b2f'}}>
              <span>₹</span>
              <input
                aria-label="Monthly spending limit"
                value={value}
                onChange={e=>setValue(e.target.value)}
                inputMode="decimal"
                placeholder="e.g. 50000"
                style={{width:'100%',border:0,outline:0,background:'transparent',fontWeight:800,color:'inherit'}}
              />
            </div>
          </label>
          <button type="submit" disabled={saving} style={{border:0,borderRadius:10,padding:'9px 12px',fontWeight:800,cursor:saving?'wait':'pointer'}}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button type="button" onClick={()=>{setEditing(false);setValue(current == null ? '' : String(current));}} style={{border:0,background:'transparent',color:'inherit',fontWeight:700,cursor:'pointer'}}>Cancel</button>
        </form>
      )}
      {message && <small role="status" style={{display:'block',marginTop:6}}>{message}</small>}
    </div>,
    target,
  );
}
