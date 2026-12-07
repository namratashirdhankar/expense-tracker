import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentPlatformRequest, platformToken } from './agent-platform';

const origin = 'https://expense.example';
const secret = 'integration-only-secret-with-at-least-32-characters';
const env = { AGENT_PLATFORM_URL: 'https://agents.example', AGENT_SHARED_SECRET: secret };
const conversationId = 'd53cf741-d179-415a-af3f-e8bc85d8f3d7';
const request = (suffix: string, body?: unknown, headers: Record<string, string> = {}) => new Request(origin + '/agent/platform' + suffix, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { origin, 'content-type': 'application/json', cookie: 'ep_session=never-forward-this', ...headers },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
afterEach(() => vi.unstubAllGlobals());

describe('shared agent proxy', () => {
  it('reports local mode without leaking configuration', async () => {
    const response = await agentPlatformRequest(new Request(origin + '/agent/status'), { OPENAI_API_KEY: 'private' }, 'u1');
    expect(await response.json()).toEqual({ provider: 'local', configured: true, mode: 'ai' });
    const basic = await agentPlatformRequest(new Request(origin + '/agent/status'), {}, 'u1');
    expect(await basic.json()).toEqual({ provider: 'local', configured: true, mode: 'basic' });
  });
  it('reports the shared assistant as unavailable when its model or service is down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok', assistant: 'unavailable' }), { headers: { 'content-type': 'application/json' } })));
    expect(await (await agentPlatformRequest(new Request(origin + '/agent/status'), env, 'u1')).json()).toEqual({ provider: 'platform', configured: true, available: false });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('connection refused'); }));
    expect(await (await agentPlatformRequest(new Request(origin + '/agent/status'), env, 'u1')).json()).toEqual({ provider: 'platform', configured: true, available: false });
    const ready = vi.fn(async () => new Response(JSON.stringify({ status: 'ok', assistant: 'ready' }), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', ready);
    expect(await (await agentPlatformRequest(new Request(origin + '/agent/status'), env, 'u1')).json()).toEqual({ provider: 'platform', configured: true, available: true });
    expect(String((ready.mock.calls[0] as unknown[])[0])).toBe('https://agents.example/expensepilot/health');
  });
  it('fails closed on partial configuration instead of silently using another provider', async () => {
    const response = await agentPlatformRequest(request('/messages', { text: 'hello' }), { AGENT_PLATFORM_URL: env.AGENT_PLATFORM_URL }, 'u1');
    expect(response.status).toBe(503);
  });
  it('signs a short-lived token bound to the current user', async () => {
    const token = await platformToken('u1', secret, 100);
    const [header, payload, signature] = token.split('.');
    expect(JSON.parse(atob(header.replace(/-/g, '+').replace(/_/g, '/')))).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')))).toEqual({ sub: 'u1', iss: 'expensepilot', aud: 'expensepilot-agent', iat: 100, exp: 400 });
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    expect(await crypto.subtle.verify('HMAC', key, Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)), new TextEncoder().encode(header + '.' + payload))).toBe(true);
  });
  it('forwards only allowed routes and server-derived identity, never browser credentials', async () => {
    const upstream = vi.fn(async () => new Response(JSON.stringify({ id: conversationId }), { status: 201, headers: { 'content-type': 'application/json', 'set-cookie': 'sensitive=true' } }));
    vi.stubGlobal('fetch', upstream);
    const response = await agentPlatformRequest(request('/conversations', { agent: 'expensepilot' }), env, 'u1');
    expect(response.status).toBe(201);
    expect(response.headers.get('set-cookie')).toBeNull();
    const [url, options] = upstream.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe('https://agents.example/expensepilot/chat/conversations');
    const headers = new Headers(options.headers);
    expect(headers.get('cookie')).toBeNull();
    expect(headers.get('authorization')).toMatch(/^Bearer /);
    expect(options.redirect).toBe('error');
    expect(options.body).toBe(JSON.stringify({ agent: 'expensepilot' }));
  });
  it('does not allow a browser to select the medical domain', async () => {
    expect((await agentPlatformRequest(request('/conversations', { agent: 'medical' }), env, 'u1')).status).toBe(400);
  });
  it('checks origin before forwarding changes', async () => {
    expect((await agentPlatformRequest(request('/messages', {}, { origin: 'https://attacker.example' }), env, 'u1')).status).toBe(403);
  });
  it.each(['/documents', '/approvals/not-an-id', '/messages?url=https://attacker.example', '/conversations?agent=medical'])('rejects unsupported destination %s', async suffix => {
    expect((await agentPlatformRequest(request(suffix, {}), env, 'u1')).status).toBe(404);
  });
  it('reads only owned conversation endpoints through the upstream authorization', async () => {
    const upstream = vi.fn(async () => Response.json({ messages: [] }));
    vi.stubGlobal('fetch', upstream);
    expect((await agentPlatformRequest(request(`/conversations/${conversationId}/messages`), env, 'u1')).status).toBe(200);
    expect(String(upstream.mock.calls[0][0])).toBe(`https://agents.example/expensepilot/chat/conversations/${conversationId}/messages`);
  });
  it('rejects oversized and malformed payloads before calling the agent', async () => {
    expect((await agentPlatformRequest(request('/messages', { text: 'x'.repeat(66000) }), env, 'u1')).status).toBe(413);
    expect((await agentPlatformRequest(request('/messages', null), env, 'u1')).status).toBe(400);
  });
  it('retains upstream conflict responses for safe retries', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'request ID was already used' }, { status: 409 })));
    const response = await agentPlatformRequest(request('/messages', {}), env, 'u1');
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain('request ID');
  });
  it('fails safely on network errors and unexpected non-JSON responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('secret upstream detail'); }));
    const response = await agentPlatformRequest(request('/messages', {}), env, 'u1');
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain('secret upstream detail');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>error</html>')));
    expect((await agentPlatformRequest(request('/messages', {}), env, 'u1')).status).toBe(502);
  });
});
