import { useState } from 'react';

export default function SyncEmailButton() {
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState('');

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
      const duplicates = Number(body.duplicates || 0) + Number(body.alreadyImported || 0);
      const unparsed = Number(body.unparsed || 0);

      const details = [
        `${checked} email${checked === 1 ? '' : 's'} checked`,
        duplicates ? `${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped` : '',
        unparsed ? `${unparsed} could not be parsed yet` : '',
      ].filter(Boolean).join(' · ');

      setMessage(imported > 0
        ? `Imported ${imported} new transaction${imported === 1 ? '' : 's'}. ${details}`
        : `No new transactions imported. ${details}`);

      window.setTimeout(() => window.location.reload(), 2200);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to sync Gmail');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div style={{
      position: 'fixed',
      top: 18,
      right: 82,
      zIndex: 50,
      display: 'flex',
      alignItems: 'center',
      gap: 10,
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      maxWidth: 'calc(100vw - 120px)',
    }}>
      {message && (
        <div role="status" style={{
          background: '#fffaf1',
          color: '#173b2f',
          border: '1px solid #eadfce',
          borderRadius: 14,
          padding: '9px 12px',
          fontSize: 12,
          boxShadow: '0 8px 24px rgba(43,59,47,.12)',
          maxWidth: 360,
        }}>
          {message}
        </div>
      )}
      <button
        type="button"
        onClick={sync}
        disabled={syncing}
        aria-label="Sync transactions from Gmail"
        style={{
          border: 'none',
          borderRadius: 999,
          background: '#0d5947',
          color: 'white',
          padding: '11px 16px',
          fontWeight: 800,
          cursor: syncing ? 'wait' : 'pointer',
          boxShadow: '0 8px 20px rgba(13,89,71,.2)',
          opacity: syncing ? 0.75 : 1,
          whiteSpace: 'nowrap',
        }}
      >
        {syncing ? '↻ Syncing…' : '↻ Sync email'}
      </button>
    </div>
  );
}
