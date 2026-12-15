import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncGmailV2 } from './main';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

// Gmail sync against a fake Gmail API: skipped emails must be remembered so repeated syncs reach older bank alerts.
let sqlite: Sqlite;
let fetched: string[];
const user = { id: 'u1', name: 'One', email: 'u1@example.com' } as any;
const b64 = (text: string) => Buffer.from(text).toString('base64url');

type Mail = { id: string; from: string; subject: string; body: string };
function fakeGmail(mails: Mail[]) {
  fetched = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/messages')) return Response.json({ messages: mails.map(m => ({ id: m.id })) });
    const id = url.pathname.split('/').pop()!;
    fetched.push(id);
    const mail = mails.find(m => m.id === id)!;
    return Response.json({
      id, snippet: '', internalDate: String(Date.parse('2026-12-01T10:00:00Z') + Number(id.replace(/\D/g, '')) * 60_000),
      payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: mail.from }, { name: 'Subject', value: mail.subject }], body: { data: b64(mail.body) } },
    });
  }));
}

beforeEach(() => {
  sqlite = migratedSqlite();
  sqlite.exec(`INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com');`);
});
afterEach(() => vi.unstubAllGlobals());

describe('Gmail sync', () => {
  it('remembers non-bank emails so later syncs reach older bank alerts', async () => {
    const newsletters: Mail[] = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, from: 'Digest <news@medium.com>', subject: 'Weekly digest', body: 'UPI tips: you paid less this week' }));
    const bank: Mail = { id: 'b99', from: 'HDFC Bank <alerts@hdfcbank.bank.in>', subject: 'UPI txn', body: 'Rs.250.00 has been debited from account **1234 to VPA cafe@upi on 01-12-26. UPI ref 512345678901' };
    fakeGmail([...newsletters, bank]);
    const env = { DB: d1(sqlite) } as any;

    const first = await syncGmailV2(env, user, 'token');
    expect(first).toMatchObject({ imported: 0, ignoredNonBank: 25, checked: 25, more: true });

    const second = await syncGmailV2(env, user, 'token');
    expect(second).toMatchObject({ imported: 1, ignoredNonBank: 30, checked: 6, more: false });
    expect(fetched.filter(id => id === 'n0')).toHaveLength(1); // fetched once, then skipped

    const third = await syncGmailV2(env, user, 'token');
    expect(third).toMatchObject({ imported: 0, alreadyImported: 1, checked: 0, more: false });

    const tx = sqlite.prepare("SELECT amount, type, review_status FROM transactions WHERE user_id = 'u1'").all();
    expect(tx).toEqual([{ amount: 250, type: 'EXPENSE', review_status: 'PENDING' }]);
    // Non-bank mail is remembered by id only.
    const ignored = sqlite.prepare("SELECT sender, subject FROM imported_messages WHERE confidence = 'ignored'").all() as any[];
    expect(ignored).toHaveLength(30);
    expect(ignored.every(row => row.sender === null && row.subject === null)).toBe(true);
  });
});
