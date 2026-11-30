import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentRequest } from './agent';

const url = 'https://example.com';
function request(path: string, body: unknown, origin = url) {
  return new Request(url + path, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
function database(draft: any = null, transaction: any = null) {
  const statements: { sql: string; params: unknown[] }[] = [];
  const db = {
    prepare(sql: string) {
      const statement = { sql, params: [] as unknown[], bind(...params: unknown[]) { this.params = params; return this; }, async first() { return sql.includes('agent_drafts') ? draft : sql.includes('FROM transactions') ? transaction : { id: 'cat' }; }, async all() { return { results: [{ id: 'cat', name: 'Food', icon: '🍔' }] }; } };
      statements.push(statement); return statement;
    },
    batch: vi.fn(async () => []),
  };
  return { db: db as any, statements };
}
function model(value: unknown) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }), { status: 200 })));
}
afterEach(() => vi.unstubAllGlobals());
describe('expense agent', () => {
  it('rejects cross-origin requests before accessing data', async () => {
    const { db } = database();
    expect((await agentRequest(request('/agent/chat', { message: 'hello' }, 'https://evil.example'), { DB: db }, 'user')).status).toBe(403);
  });
  it('does not save incomplete model proposals', async () => {
    const { db } = database(); model({ intent: 'expense', amount: null, description: 'lunch' });
    const res = await agentRequest(request('/agent/chat', { message: 'lunch' }), { DB: db, OPENAI_API_KEY: 'key' }, 'user');
    expect((await res.json() as any).text).toContain('valid amount');
    expect(db.batch).not.toHaveBeenCalled();
  });
  it('creates a draft, not a transaction, before confirmation', async () => {
    const { db, statements } = database(); model({ intent: 'expense', amount: 12.5, description: 'Lunch', categoryId: 'cat' });
    const res = await agentRequest(request('/agent/chat', { message: 'lunch 12.50' }), { DB: db, OPENAI_API_KEY: 'key' }, 'user');
    expect((await res.json() as any).draft.amount).toBe(12.5);
    expect(statements.some(s => s.sql.includes('INSERT INTO agent_drafts'))).toBe(true);
    expect(statements.some(s => s.sql.includes('INTO transactions'))).toBe(false);
  });
  it('checks ownership and uses an idempotent transaction on confirmation', async () => {
    const { db, statements } = database({ amount: 12, description: 'Lunch', category_id: 'cat', created_at: new Date().toISOString(), confirmed_at: null });
    const res = await agentRequest(request('/agent/confirm', { draftId: 'draft' }), { DB: db }, 'user');
    expect(res.status).toBe(200);
    expect(statements.find(s => s.sql.includes('SELECT * FROM agent_drafts'))?.params).toEqual(['draft', 'user']);
    const insert = statements.find(s => s.sql.includes('INSERT INTO transactions'));
    expect(insert?.sql).toContain('ON CONFLICT(id) DO NOTHING');
    expect(insert?.params.slice(0, 2)).toEqual(['draft', 'user']);
    expect(db.batch).toHaveBeenCalledTimes(1);
  });
  it('does not re-insert an already confirmed draft (a later-deleted expense must not come back)', async () => {
    const { db, statements } = database({ amount: 12, description: 'Lunch', category_id: null, created_at: new Date(Date.now() - 3 * 3600000).toISOString(), confirmed_at: new Date().toISOString() });
    const res = await agentRequest(request('/agent/confirm', { draftId: 'draft' }), { DB: db }, 'user');
    expect(res.status).toBe(200);
    expect((await res.json() as any).saved).toBe(true);
    expect(db.batch).not.toHaveBeenCalled();
    expect(statements.some(s => s.sql.includes('INTO transactions'))).toBe(false);
  });
  it('treats a retry after the draft was cleaned up as saved when the transaction exists', async () => {
    const { db, statements } = database(null, { id: 'draft' });
    const res = await agentRequest(request('/agent/confirm', { draftId: 'draft' }), { DB: db }, 'user');
    expect(res.status).toBe(200);
    expect(statements.find(s => s.sql.includes('FROM transactions'))?.params).toEqual(['draft', 'user']);
    expect(db.batch).not.toHaveBeenCalled();
  });
  it('returns 404 for an unknown draft with no saved transaction', async () => {
    const { db } = database(null, null);
    const res = await agentRequest(request('/agent/confirm', { draftId: 'missing' }), { DB: db }, 'user');
    expect(res.status).toBe(404);
    expect(db.batch).not.toHaveBeenCalled();
  });
  it('handles a model response that is valid JSON but not an object', async () => {
    const { db } = database(); model(null);
    const res = await agentRequest(request('/agent/chat', { message: 'hi' }), { DB: db, OPENAI_API_KEY: 'key' }, 'user');
    expect(res.status).toBe(200);
    expect((await res.json() as any).text).toContain('Please describe an expense');
    expect(db.batch).not.toHaveBeenCalled();
  });
  it('reports a missing OpenAI key without calling the model', async () => {
    const { db } = database(); const fetchSpy = vi.fn(); vi.stubGlobal('fetch', fetchSpy);
    const res = await agentRequest(request('/agent/chat', { message: 'lunch 100' }), { DB: db }, 'user');
    expect(res.status).toBe(503);
    expect((await res.json() as any).error).toContain('not configured');
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('rejects expired drafts', async () => {
    const { db } = database({ created_at: new Date(Date.now() - 31 * 60000).toISOString(), confirmed_at: null });
    const res = await agentRequest(request('/agent/confirm', { draftId: 'draft' }), { DB: db }, 'user');
    expect(res.status).toBe(400);
    expect(db.batch).not.toHaveBeenCalled();
  });
});
