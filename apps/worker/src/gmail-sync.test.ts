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

describe('bank senders only', () => {
  it('accepts bank domains and rejects everything else, whatever the display name says', async () => {
    const { isBankSender } = await import('./main');
    for (const sender of ['HDFC Bank InstaAlerts <alerts@hdfcbank.bank.in>', 'alerts@hdfcbank.net', 'Axis Bank Alerts <alerts@axis.bank.in>',
      'canarabank@canarabank.com', 'SBI <donotreply.sbiatm@alerts.sbi.co.in>', 'Bank of Maharashtra <x@bankofmaharashtra.bank.in>',
      'SBM Bank <alerts@sbmbank.co.in>', 'ICICI <credit_cards@icicibank.com>', 'Amex <AmericanExpress@welcome.americanexpress.com>']) {
      expect(isBankSender(sender), sender).toBe(true);
    }
    for (const sender of ['Medium Daily Digest <noreply@medium.com>', 'Swiggy <noreply@swiggy.in>', 'Tata Mutual Fund <x@camsonline.com>',
      'Quantum Mutual Fund <x@quantumamc.com>', 'HDFC Bank <offers@hdfc-rewards.example.com>', 'Indeed <alert@match.indeed.com>',
      'Zerodha <no-reply@zerodha.net>', 'sbi lookalike <x@notsbi-alerts.com>', 'no address at all']) {
      expect(isBankSender(sender), sender).toBe(false);
    }
  });

  it('migration 0017 removes pending non-bank imports, keeps bank and approved ones, and stops re-import', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    sqlite.exec(`
      INSERT INTO accounts (id,user_id,name,type,provider) VALUES ('a-hdfc','u1','HDFC alerts','email_import','HDFC'),('a-medium','u1','MEDIUM alerts','email_import','MEDIUM'),('a-swiggy','u1','SWIGGY alerts','email_import','SWIGGY');
      INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,occurred_at,account_id,created_at,updated_at) VALUES
        ('t-bank','u1',250,'INR','EXPENSE','PENDING','UPI','2026-12-01T00:00:00Z','a-hdfc','2026-12-01','2026-12-01'),
        ('t-news','u1',5,'INR','EXPENSE','PENDING','Digest','2026-12-01T00:00:00Z','a-medium','2026-12-01','2026-12-01'),
        ('t-swiggy-ok','u1',218,'INR','EXPENSE','APPROVED','Order','2026-12-01T00:00:00Z','a-swiggy','2026-12-01','2026-12-01'),
        ('t-manual','u1',99,'INR','EXPENSE','PENDING','Manual','2026-12-01T00:00:00Z',NULL,'2026-12-01','2026-12-01');
      INSERT INTO imported_messages (id,user_id,provider,provider_message_id,sender,subject,confidence,transaction_id) VALUES
        ('m-bank','u1','gmail','g1','HDFC Bank <alerts@hdfcbank.bank.in>','UPI','high','t-bank'),
        ('m-news','u1','gmail','g2','Medium <noreply@medium.com>','Digest','medium','t-news'),
        ('m-swiggy','u1','gmail','g3','Swiggy <noreply@swiggy.in>','Order','high','t-swiggy-ok'),
        ('m-low','u1','gmail','g4','Quora <digest@quora.com>','Weekly','low',NULL);
    `);
    sqlite.exec(readFileSync(join(__dirname, '..', 'migrations', '0017_bank_email_only.sql'), 'utf8'));
    const ids = (sqlite.prepare("SELECT id FROM transactions ORDER BY id").all() as any[]).map(r => r.id);
    expect(ids).toEqual(['t-bank', 't-manual', 't-swiggy-ok']);
    expect(sqlite.prepare("SELECT confidence, sender, subject, transaction_id FROM imported_messages WHERE id = 'm-news'").get())
      .toEqual({ confidence: 'ignored', sender: null, subject: null, transaction_id: null });
    expect(sqlite.prepare("SELECT confidence, sender FROM imported_messages WHERE id = 'm-low'").get()).toEqual({ confidence: 'ignored', sender: null });
    expect(sqlite.prepare("SELECT confidence FROM imported_messages WHERE id = 'm-bank'").get()).toEqual({ confidence: 'high' });
    const active = (sqlite.prepare("SELECT id FROM accounts WHERE active = 1 ORDER BY id").all() as any[]).map(r => r.id);
    expect(active).toEqual(['a-hdfc', 'a-swiggy']);

    // The ignored email is skipped by the next sync instead of being imported again.
    fakeGmail([{ id: 'g2', from: 'Medium <noreply@medium.com>', subject: 'Digest', body: 'Rs.5 debited UPI' }]);
    const result = await syncGmailV2({ DB: d1(sqlite) } as any, user, 'token');
    expect(result).toMatchObject({ imported: 0, checked: 0, ignoredNonBank: 1 });
  });
});
