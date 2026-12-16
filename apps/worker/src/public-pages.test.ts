import { describe, expect, it } from 'vitest';
import app from './app-main';
import { d1, migratedSqlite } from './test-sqlite-d1';

// Google's OAuth "Publish app" needs a public homepage that links to a public privacy policy.
const get = (path: string, cookie?: string) =>
  app.fetch(new Request('https://app.example' + path, { headers: cookie ? { cookie } : {} }), { DB: d1(migratedSqlite()) } as any);

describe('public pages', () => {
  it('serves the privacy policy without signing in', async () => {
    const res = await get('/privacy');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain('ExpensePilot privacy policy');
    expect(html).toContain('Limited Use');
    expect(html).toContain('cannot send, change or delete your email');
  });

  it('serves the privacy policy even with an unknown session cookie', async () => {
    const res = await get('/privacy', 'ep_session=nope');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('ExpensePilot privacy policy');
  });

  it('links the privacy policy from the signed-out homepage', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('href="/privacy"');
  });
});
