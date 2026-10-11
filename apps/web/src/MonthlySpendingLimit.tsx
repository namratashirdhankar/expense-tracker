import { FormEvent, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const money = (value:number) => new Intl.NumberFormat('en-IN', {
  style:'currency', currency:'INR', maximumFractionDigits:0,
}).format(value);

export default function MonthlySpendingLimit() {
  const [target, setTarget] = useState<Element | null>(null);
  const [current, setCurrent] = useState(80000);
  const [value, setValue] = useState('80000');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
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

  useEffect(() => {
    fetch('/dashboard')
      .then(r => r.ok ? r.json() : Promise.reject())
      .then(body => {
        const limit = Number(body.budget || 80000);
        setCurrent(limit);
        setValue(String(limit));
      })
      .catch(() => {});
  }, []);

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
        headers:{'content-type':'application/json'},
        body:JSON.stringify({ monthlySpendingLimit: limit }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not save limit');
      setCurrent(limit);
      setEditing(false);
      setMessage('Monthly limit updated.');
      window.setTimeout(() => window.location.reload(), 700);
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
            <b>{money(current)}</b>
          </div>
          <button
            type="button"
            onClick={() => { setEditing(true); setMessage(''); }}
            style={{border:'1px solid rgba(255,255,255,.35)',background:'rgba(255,255,255,.12)',color:'inherit',borderRadius:999,padding:'7px 11px',fontWeight:800,cursor:'pointer'}}
          >
            Edit limit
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
                style={{width:'100%',border:0,outline:0,background:'transparent',fontWeight:800,color:'inherit'}}
              />
            </div>
          </label>
          <button type="submit" disabled={saving} style={{border:0,borderRadius:10,padding:'9px 12px',fontWeight:800,cursor:'pointer'}}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button type="button" onClick={()=>setEditing(false)} style={{border:0,background:'transparent',color:'inherit',fontWeight:700,cursor:'pointer'}}>Cancel</button>
        </form>
      )}
      {message && <small role="status" style={{display:'block',marginTop:6}}>{message}</small>}
    </div>,
    target,
  );
}
