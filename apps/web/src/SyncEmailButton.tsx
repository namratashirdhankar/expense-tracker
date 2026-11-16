import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { refreshAppSafely } from './appRefresh';

export default function SyncEmailButton() {
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState('');
  const [target, setTarget] = useState<Element | null>(null);

  useEffect(() => {
    setTarget(document.querySelector('.brandbar'));
  }, []);

  const sync = async () => {
    if (syncing) return;
    setSyncing(true);
    setMessage('');
    try {
      const response = await fetch('/gmail/sync', { method: 'POST' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Unable to sync Gmail');

      const imported = Number(body.imported || 0);
      const checked = Number(body.checked || 0);
      const duplicates = Number(body.duplicates || body.alreadyImported || 0);
      const unparsed = Number(body.unparsed || 0);
      const remaining = Number(body.remaining || 0);

      const baseMessage = imported > 0
        ? `${imported} imported · ${duplicates} duplicates skipped${remaining > 0 ? ` · ${remaining} remaining` : ''}`
        : `No new transactions · ${checked} checked${unparsed > 0 ? ` · ${unparsed} not matched` : ''}`;

      const refreshed = await refreshAppSafely();
      setMessage(refreshed ? baseMessage : `${baseMessage} · screen refresh pending`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to sync Gmail');
    } finally {
      setSyncing(false);
    }
  };

  if (!target) return null;

  return createPortal(
    <div style={{
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      marginLeft: 'auto',
      flexShrink: 0,
    }}>
      {message && (
        <div role="status" style={{
          position: 'absolute',
          top: '100%',
          right: 12,
          marginTop: 8,
          background: '#fffaf1',
          color: '#173b2f',
          border: '1px solid #173b2f',
          borderRadius: 12,
          padding: '8px 10px',
          fontSize: 11,
          lineHeight: 1.35,
          boxShadow: '0 8px 20px rgba(43,59,47,.14)',
          maxWidth: 250,
          zIndex: 20,
        }}>
          {message}
        </div>
      )}
      <button
        type="button"
        onClick={sync}
        disabled={syncing}
        aria-label="Sync bank transactions from Gmail"
        title="Sync bank transactions from Gmail"
        style={{
          border: '2px solid #173b2f',
          borderRadius: 999,
          background: '#0d5947',
          color: 'white',
          padding: '8px 11px',
          fontWeight: 800,
          fontSize: 11,
          cursor: syncing ? 'wait' : 'pointer',
          boxShadow: '2px 3px 0 #173b2f',
          opacity: syncing ? 0.75 : 1,
          whiteSpace: 'nowrap',
        }}
      >
        {syncing ? '↻ Syncing…' : '↻ Sync'}
      </button>
    </div>,
    target,
  );
}
