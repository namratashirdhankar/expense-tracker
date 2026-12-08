// Write approvals for agent transaction changes.
//
// The agent platform can only write through /agent/tools with a service token. A write is allowed only when the user
// confirmed that exact change in the ExpensePilot UI. The Worker mints an approval when the user approves the pending
// interrupt (agent-platform.ts), bound to the user, the tool and a hash of the canonical arguments. /agent/tools consumes
// it atomically in the same D1 batch as the write (agent-tools.ts), so a forged, expired, replayed, mismatched or
// another user's approval cannot write.
type Row = Record<string, any>;

export const WRITE_TOOLS = ['create_transaction', 'update_transaction', 'delete_transaction'] as const;
export type WriteTool = typeof WRITE_TOOLS[number];
export const APPROVAL_TTL_MS = 2 * 60 * 1000;

export const isWriteTool = (name: unknown): name is WriteTool => WRITE_TOOLS.includes(name as WriteTool);

// Strings are trimmed because the platform's tool schemas trim them before calling the Worker.
function canonicalize(value: unknown): unknown {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Row)[key];
      if (entry !== undefined) out[key] = canonicalize(entry);
    }
    return out;
  }
  return value;
}

export async function argsHash(tool: string, args: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ tool, args: canonicalize(args) })));
  return [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
}

/** Called after the user approves a pending interrupt. Only the Worker session route can reach this. */
export async function mintWriteApproval(db: D1Database, userId: string, conversationId: string, callId: string, tool: WriteTool, args: unknown, now = Date.now()): Promise<string> {
  const id = crypto.randomUUID();
  await db.prepare('INSERT INTO write_approvals (id,user_id,conversation_id,call_id,tool,args_hash,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(id, userId, conversationId, callId, tool, await argsHash(tool, args), now, now + APPROVAL_TTL_MS).run();
  return id;
}

/** The id of a live, unused approval for exactly this user, tool and arguments, or null. */
export async function findWriteApproval(db: D1Database, userId: string, tool: WriteTool, args: unknown, now = Date.now()): Promise<string | null> {
  const row = await db.prepare('SELECT id FROM write_approvals WHERE user_id = ? AND tool = ? AND args_hash = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY created_at LIMIT 1')
    .bind(userId, tool, await argsHash(tool, args), now).first<Row>();
  return row ? String(row.id) : null;
}

/** Consumes an approval inside a D1 batch. The write is gated on `consumed_by` being this operation (see gateSql). */
export function consumeStatement(db: D1Database, approvalId: string, userId: string, operationId: string, now = Date.now()) {
  return db.prepare('UPDATE write_approvals SET consumed_at = ?, consumed_by = ? WHERE id = ? AND user_id = ? AND consumed_at IS NULL AND expires_at > ?')
    .bind(now, operationId, approvalId, userId, now);
}

export const gateSql = 'EXISTS (SELECT 1 FROM write_approvals WHERE id = ? AND consumed_by = ?)';
