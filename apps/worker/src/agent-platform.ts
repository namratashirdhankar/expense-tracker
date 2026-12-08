import { isWriteTool, mintWriteApproval } from './write-approvals';

interface PlatformEnv {
  DB?: D1Database;
  AGENT_PLATFORM_URL?: string;
  AGENT_SHARED_SECRET?: string;
  OPENAI_API_KEY?: string;
}

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
const encodeJson = (value: unknown) => encode(new TextEncoder().encode(JSON.stringify(value)));

// Only the authenticated Worker creates these short-lived credentials. They never reach the browser.
export async function platformToken(userId: string, secret: string, now = Math.floor(Date.now() / 1000)) {
  if (secret.length < 32) throw new Error('Agent shared secret must be at least 32 characters');
  const payload = `${encodeJson({ alg: 'HS256', typ: 'JWT' })}.${encodeJson({
    sub: userId, iss: 'expensepilot', aud: 'expensepilot-agent', iat: now, exp: now + 300,
  })}`;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `${payload}.${encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))))}`;
}

// The browser only learns whether the shared assistant can answer, never why or where it runs.
async function platformAvailable(raw: string): Promise<boolean> {
  try {
    const base = new URL(raw);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) return false;
    base.pathname = base.pathname.replace(/\/$/, '') + '/expensepilot/health';
    const response = await fetch(base, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (!response.ok) { await response.body?.cancel(); return false; }
    const health = await response.json().catch(() => null) as { status?: string; assistant?: string } | null;
    return health?.status === 'ok' && health.assistant !== 'unavailable';
  } catch { return false; }
}

export async function agentPlatformRequest(request: Request, env: PlatformEnv, userId: string): Promise<Response> {
  const url = new URL(request.url);
  const configured = Boolean(env.AGENT_PLATFORM_URL && env.AGENT_SHARED_SECRET && env.AGENT_SHARED_SECRET.length >= 32);
  if (url.pathname === '/agent/status') {
    if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
    // Basic mode (deterministic parsing) always works; the AI model is optional.
    if (!env.AGENT_PLATFORM_URL) return json({ provider: 'local', configured: true, mode: env.OPENAI_API_KEY ? 'ai' : 'basic' });
    return json({ provider: 'platform', configured, available: configured && await platformAvailable(env.AGENT_PLATFORM_URL) });
  }
  if (!configured) return json({ error: 'The shared AI agent is not configured. Set AGENT_PLATFORM_URL and AGENT_SHARED_SECRET on the server.' }, 503);

  const suffix = url.pathname.slice('/agent/platform'.length);
  const uuid = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
  const allowed = suffix === '/conversations' && ['GET', 'POST'].includes(request.method)
    || new RegExp(`^/conversations/${uuid}/messages$`).test(suffix) && request.method === 'GET'
    || suffix === '/messages' && request.method === 'POST'
    || new RegExp(`^/approvals/${uuid}$`).test(suffix) && request.method === 'POST';
  if (!allowed || url.search) return json({ error: 'Agent route not found.' }, 404);
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return json({ error: 'Invalid request origin.' }, 403);

  let body: string | undefined;
  let parsedBody: Record<string, unknown> | null = null;
  if (request.method === 'POST') {
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return json({ error: 'Use application/json.' }, 415);
    // Bound the actual bytes, including chunked requests, before forwarding to the service.
    const reader = request.body?.getReader();
    const parts: Uint8Array[] = [];
    let bytes = 0;
    if (reader) {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 64 * 1024) { await reader.cancel(); return json({ error: 'Agent request is too large.' }, 413); }
        parts.push(value);
      }
    }
    const joined = new Uint8Array(bytes);
    let offset = 0;
    for (const part of parts) { joined.set(part, offset); offset += part.length; }
    body = new TextDecoder().decode(joined);
    try {
      const parsed = JSON.parse(body);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      if (suffix === '/conversations' && parsed.agent !== 'expensepilot') return json({ error: 'Only the ExpensePilot agent is available.' }, 400);
      parsedBody = parsed;
    } catch { return json({ error: 'Send a JSON object.' }, 400); }
  }

  let base: URL;
  try {
    base = new URL(env.AGENT_PLATFORM_URL!);
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new Error();
    base.pathname = base.pathname.replace(/\/$/, '') + '/expensepilot/chat' + suffix;
  } catch { return json({ error: 'The shared AI agent server URL is invalid.' }, 503); }
  // A user's approval of a pending write is the only thing that lets the agent save it (see write-approvals.ts).
  let minted: string | null = null;
  if (suffix.startsWith('/approvals/') && parsedBody?.approved === true) {
    const approval = await approveWrite(env, userId, base, conversationId(suffix), parsedBody);
    if (approval.refused) return approval.refused;
    minted = approval.id;
  }
  try {
    const response = await fetch(base, {
      method: request.method,
      headers: { authorization: `Bearer ${await platformToken(userId, env.AGENT_SHARED_SECRET!)}`, 'content-type': 'application/json', accept: 'application/json' },
      body, redirect: 'error', signal: AbortSignal.timeout(125000),
    });
    // The agent did not accept the decision, so it cannot run the write. Drop the approval unless a write already used it.
    if (minted && !response.ok) await env.DB!.prepare('DELETE FROM write_approvals WHERE id = ? AND consumed_at IS NULL').bind(minted).run();
    if (!response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel();
      return json({ error: 'The shared AI agent returned an invalid response.' }, 502);
    }
    // Do not forward upstream cookies, authorization or CORS headers to the browser.
    return new Response(response.body, { status: response.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  } catch { return json({ error: 'The shared AI agent is unavailable. Retry the same request to check its result.' }, 502); }
}

const conversationId = (suffix: string) => suffix.split('/')[2];

// Reads the interrupt the user is approving from the agent service, then mints an approval for the arguments that
// will actually run (the edited ones, if the user changed them). Stale or unknown decisions are refused here.
async function approveWrite(env: PlatformEnv, userId: string, base: URL, conversation: string, decision: Record<string, unknown>): Promise<{ refused?: Response; id?: string }> {
  if (!env.DB) return { refused: json({ error: 'Write approvals are not configured.' }, 503) };
  let pending: unknown;
  try {
    const messages = new URL(base);
    messages.pathname = messages.pathname.replace(/\/approvals\/.*$/, '') + '/conversations/' + conversation + '/messages';
    const response = await fetch(messages, {
      headers: { authorization: `Bearer ${await platformToken(userId, env.AGENT_SHARED_SECRET!)}`, accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) { await response.body?.cancel(); throw new Error(); }
    pending = ((await response.json()) as { pending?: unknown }).pending;
  } catch { return { refused: json({ error: 'The shared AI agent is unavailable. Retry the same request to check its result.' }, 502) }; }
  // No matching pending interrupt means a stale or already-answered decision. Forward it anyway: the agent service
  // answers it (409, or the stored result of an identical retry) and nothing is written without an approval.
  const item = Array.isArray(pending) ? pending.find((entry: Record<string, unknown>) => entry?.callId === decision.callId && entry?.interruptId === decision.interruptId) as Record<string, unknown> | undefined : undefined;
  if (!item || !isWriteTool(item.tool)) return {};
  const args = (decision.args ?? item.args) as Record<string, unknown> | undefined;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { refused: json({ error: 'approval arguments are invalid' }, 400) };
  return { id: await mintWriteApproval(env.DB, userId, conversation, String(item.callId), item.tool, args) };
}
