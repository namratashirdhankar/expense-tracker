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
    const mail = mails.find(m => m.id === id);
    if (!mail) return Response.json({ error: { message: 'Not found' } }, { status: 404 });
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
    expect(result).toMatchObject({ imported: 0, ignoredNonBank: 1 });
    expect(fetched).not.toContain('g2');
  });
});

describe('re-reading Review items from the older parser', () => {
  it('removes offers, renames pending items, and leaves approved ones alone', async () => {
    sqlite.exec(`
      INSERT INTO accounts (id,user_id,name,type,active) VALUES ('a-hdfc','u1','HDFC alerts','email_import',1);
      INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,merchant_raw,occurred_at,account_id,created_at,updated_at) VALUES
        ('t-emi','u1',51490,'INR','EXPENSE','PENDING','SmartEMI','SmartEMI today','SmartEMI today','2026-12-16T00:00:00Z','a-hdfc','2026-12-16','2026-12-16'),
        ('t-junk','u1',1099,'INR','EXPENSE','PENDING','Rs. 1099','Rs. 1099','Rs. 1099','2026-12-15T00:00:00Z','a-hdfc','2026-12-15','2026-12-15'),
        ('t-edited','u1',300,'INR','EXPENSE','PENDING','Rs. 300','Chai with team','Rs. 300','2026-12-14T00:00:00Z','a-hdfc','2026-12-14','2026-12-14'),
        ('t-approved','u1',777,'INR','EXPENSE','APPROVED','Offer','SmartEMI','SmartEMI','2026-12-13T00:00:00Z','a-hdfc','2026-12-13','2026-12-13');
      INSERT INTO imported_messages (id,user_id,provider,provider_message_id,sender,subject,confidence,transaction_id) VALUES
        ('m-emi','u1','gmail','g-emi','HDFC Bank <alerts@hdfcbank.bank.in>','SmartEMI today','medium','t-emi'),
        ('m-junk','u1','gmail','g-junk','HDFC Bank <alerts@hdfcbank.bank.in>','Rs. 1099','medium','t-junk'),
        ('m-edited','u1','gmail','g-edited','HDFC Bank <alerts@hdfcbank.bank.in>','Rs. 300','medium','t-edited'),
        ('m-approved','u1','gmail','g-approved','HDFC Bank <alerts@hdfcbank.bank.in>','SmartEMI','high','t-approved');
    `);
    const hdfc = 'HDFC Bank <alerts@hdfcbank.bank.in>';
    const mails: Mail[] = [
      { id: 'g-emi', from: hdfc, subject: 'SmartEMI today', body: 'Your purchase of Rs. 51,490 at CROMA is eligible for SmartEMI. Convert now.' },
      { id: 'g-junk', from: hdfc, subject: 'Rs. 1099', body: 'Thank you for using your HDFC Bank Credit Card ending 1234 for Rs 1099.00 at AMAZON PAY INDIA on 15-12-2026.' },
      { id: 'g-edited', from: hdfc, subject: 'Rs. 300', body: 'Rs.300.00 has been debited from account **1234 to VPA chai@ybl CHAI POINT on 14-12-26.' },
      { id: 'g-approved', from: hdfc, subject: 'SmartEMI', body: 'Convert to SmartEMI.' },
    ];
    fakeGmail(mails);
    const env = { DB: d1(sqlite) } as any;
    const first = await syncGmailV2(env, user, 'token');
    expect(first).toMatchObject({ imported: 0, removedNonTransactions: 1, repaired: 2, more: false });

    const rows = Object.fromEntries((sqlite.prepare('SELECT id, merchant, review_status FROM transactions').all() as any[]).map(r => [r.id, r]));
    expect(rows['t-emi']).toBeUndefined();
    expect(rows['t-junk'].merchant).toMatch(/amazon/i);
    expect(rows['t-edited'].merchant).toMatch(/chai point/i);
    expect(rows['t-approved'].merchant).toBe('SmartEMI');
    expect(sqlite.prepare("SELECT confidence, transaction_id, sender FROM imported_messages WHERE id = 'm-emi'").get()).toEqual({ confidence: 'ignored', transaction_id: null, sender: null });
    expect(fetched).not.toContain('g-approved');

    // Each email is re-read once; the removed offer is not imported again.
    fakeGmail(mails);
    const second = await syncGmailV2(env, user, 'token');
    expect(second).toMatchObject({ imported: 0, removedNonTransactions: 0, repaired: 0 });
    expect(fetched).toEqual([]);
  });

  it('spreads re-reading over several syncs within the fetch budget', async () => {
    const hdfc = 'HDFC Bank <alerts@hdfcbank.bank.in>';
    const mails: Mail[] = [];
    for (let i = 0; i < 30; i++) {
      sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,merchant_raw,occurred_at,created_at,updated_at)
        VALUES (?, 'u1', 10, 'INR', 'EXPENSE', 'PENDING', 'Rs. 10', 'Rs. 10', 'Rs. 10', ?, '2026-12-01', '2026-12-01')`).run(`t${i}`, `2026-12-01T00:${String(i).padStart(2, '0')}:00Z`);
      sqlite.prepare(`INSERT INTO imported_messages (id,user_id,provider,provider_message_id,sender,subject,confidence,transaction_id) VALUES (?, 'u1', 'gmail', ?, ?, 'Rs. 10', 'medium', ?)`).run(`m${i}`, `r${i}`, hdfc, `t${i}`);
      mails.push({ id: `r${i}`, from: hdfc, subject: 'Rs. 10', body: `Rs.10.00 has been debited from account **1234 to VPA shop${i}@ybl SHOP NUMBER ${i} on 01-12-26.` });
    }
    // Gmail search returns none of them as new candidates; only the re-read pass fetches.
    fakeGmail([]);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/messages')) return Response.json({ messages: [] });
      const mail = mails.find(m => m.id === url.pathname.split('/').pop())!;
      return Response.json({ id: mail.id, snippet: '', payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: mail.from }, { name: 'Subject', value: mail.subject }], body: { data: b64(mail.body) } } });
    }));
    const env = { DB: d1(sqlite) } as any;
    const first = await syncGmailV2(env, user, 'token');
    expect(first).toMatchObject({ repaired: 25, more: true });
    const second = await syncGmailV2(env, user, 'token');
    expect(second).toMatchObject({ repaired: 5, more: false });
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE merchant LIKE 'Shop%'").get() as any).n).toBe(30);
  });
});

describe('categories on sync', () => {
  it('categorizes new imports by merchant and fixes uncategorized Review items, leaving user choices alone', async () => {
    sqlite.exec(`
      INSERT INTO categories (id,user_id,name,icon,kind) VALUES ('c-food','u1','Food','🍔','expense'),('c-bills','u1','Bills','💳','expense'),('c-other','u1','Other','✨','expense');
      INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,merchant_raw,occurred_at,category_id,category_source,created_at,updated_at) VALUES
        ('t-wrong','u1',250,'INR','EXPENSE','PENDING','x','Zomato','Zomato','2026-12-01T00:00:00Z','c-bills',NULL,'2026-12-01','2026-12-01'),
        ('t-user','u1',90,'INR','EXPENSE','PENDING','x','Zomato','Zomato','2026-12-01T00:00:00Z','c-bills','user','2026-12-01','2026-12-01'),
        ('t-unknown','u1',40,'INR','EXPENSE','PENDING','x','Ravi Kumar','Ravi Kumar','2026-12-01T00:00:00Z','c-bills',NULL,'2026-12-01','2026-12-01');
    `);
    fakeGmail([{ id: 'b1', from: 'HDFC Bank <alerts@hdfcbank.bank.in>', subject: 'UPI txn', body: 'Rs.420.00 has been debited from account **1234 to VPA swiggy.stores@axb SWIGGY LIMITED on 16-12-26. Alert footer: pay your credit card bill on mobile banking.' }]);
    const result = await syncGmailV2({ DB: d1(sqlite) } as any, user, 'token');
    expect(result).toMatchObject({ imported: 1, recategorized: 2 });
    const cat = (id: string) => (sqlite.prepare('SELECT category_id FROM transactions WHERE id = ?').get(id) as any).category_id;
    expect(cat('t-wrong')).toBe('c-food');
    expect(cat('t-user')).toBe('c-bills');
    expect(cat('t-unknown')).toBe('c-other');
    expect((sqlite.prepare("SELECT category_id, merchant FROM transactions WHERE id NOT LIKE 't-%'").get() as any)).toMatchObject({ category_id: 'c-food' });
  });
});

describe('EMI conversions', () => {
  it('removes pending SmartEMI items without re-reading Gmail, keeps approved ones, and never re-imports them', async () => {
    sqlite.exec(`
      INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,merchant_raw,occurred_at,created_at,updated_at) VALUES
        ('t-emi','u1',10544,'INR','EXPENSE','PENDING','Card xx6683 Update: SmartEMI is now active','Card xx6683 Update SmartEMI is no','x','2026-12-14T00:00:00Z','2026-12-14','2026-12-14'),
        ('t-ok','u1',420,'INR','EXPENSE','PENDING','UPI txn','Swiggy','Swiggy','2026-12-14T00:00:00Z','2026-12-14','2026-12-14'),
        ('t-emi-approved','u1',999,'INR','EXPENSE','APPROVED','SmartEMI','SmartEMI','SmartEMI','2026-12-10T00:00:00Z','2026-12-10','2026-12-10');
      INSERT INTO imported_messages (id,user_id,provider,provider_message_id,sender,subject,confidence,transaction_id,parser_version) VALUES
        ('m-emi','u1','gmail','g-emi','HDFC <alerts@hdfcbank.bank.in>','Card xx6683 Update: SmartEMI is now active','high','t-emi',1),
        ('m-ok','u1','gmail','g-ok','HDFC <alerts@hdfcbank.bank.in>','UPI txn','high','t-ok',99),
        ('m-emi-approved','u1','gmail','g-emi-approved','HDFC <alerts@hdfcbank.bank.in>','SmartEMI','high','t-emi-approved',1);
    `);
    const emi: Mail = { id: 'g-emi', from: 'HDFC <alerts@hdfcbank.bank.in>', subject: 'Card xx6683 Update: SmartEMI is now active', body: 'Rs.10,544 has been converted into SmartEMI.' };
    fakeGmail([emi]);
    const env = { DB: d1(sqlite) } as any;
    const result = await syncGmailV2(env, user, 'token');
    expect(result).toMatchObject({ imported: 0, removedNonTransactions: 1 });
    expect(fetched).toEqual([]);
    const ids = (sqlite.prepare('SELECT id FROM transactions ORDER BY id').all() as any[]).map(r => r.id);
    expect(ids).toEqual(['t-emi-approved', 't-ok']);
    expect(sqlite.prepare("SELECT confidence, transaction_id FROM imported_messages WHERE id = 'm-emi'").get()).toEqual({ confidence: 'ignored', transaction_id: null });
  });

  it('shares the fetch budget between new emails and re-reading old Review items', async () => {
    const hdfc = 'HDFC Bank <alerts@hdfcbank.bank.in>';
    const mails: Mail[] = [];
    for (let i = 0; i < 20; i++) {
      sqlite.prepare(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,merchant,merchant_raw,occurred_at,created_at,updated_at)
        VALUES (?, 'u1', 10, 'INR', 'EXPENSE', 'PENDING', 'Rs. 10', 'Rs. 10', 'Rs. 10', '2026-12-01T00:00:00Z', '2026-12-01', '2026-12-01')`).run(`old${i}`);
      sqlite.prepare(`INSERT INTO imported_messages (id,user_id,provider,provider_message_id,sender,subject,confidence,transaction_id) VALUES (?, 'u1', 'gmail', ?, ?, 'Rs. 10', 'medium', ?)`).run(`mo${i}`, `old${i}`, hdfc, `old${i}`);
      mails.push({ id: `old${i}`, from: hdfc, subject: 'Rs. 10', body: `Rs.10.00 has been debited from account **1234 to VPA shop${i}@ybl SHOP ${i} on 01-12-26.` });
    }
    const fresh: Mail[] = Array.from({ length: 40 }, (_, i) => ({ id: `new${i}`, from: hdfc, subject: 'UPI txn', body: `Rs.${i + 1}.00 has been debited from account **1234 to VPA cafe${i}@ybl CAFE ${i} on 02-12-26.` }));
    fakeGmail(fresh);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/messages')) return Response.json({ messages: fresh.map(m => ({ id: m.id })) });
      const id = url.pathname.split('/').pop()!;
      const mail = [...fresh, ...mails].find(m => m.id === id)!;
      return Response.json({ id, snippet: '', internalDate: String(Date.parse('2026-12-02T10:00:00Z')), payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: mail.from }, { name: 'Subject', value: mail.subject }], body: { data: b64(mail.body) } } });
    }));
    const result = await syncGmailV2({ DB: d1(sqlite) } as any, user, 'token');
    expect(result).toMatchObject({ imported: 15, repaired: 10, more: true, checked: 25 });
  });
});

describe('original email preview', () => {
  it('requires a session and only finds the owner\'s imported transactions', async () => {
    const { default: app } = await import('./app-main');
    sqlite.exec(`
      INSERT INTO users (id,name,email) VALUES ('u2','Two','u2@example.com');
      INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z'),('s2','u2','2099-01-01T00:00:00Z');
      INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,occurred_at,created_at,updated_at) VALUES ('t1','u1',5,'INR','EXPENSE','PENDING','x','2026-12-01','2026-12-01','2026-12-01');
      INSERT INTO imported_messages (id,user_id,provider,provider_message_id,confidence,transaction_id) VALUES ('m1','u1','gmail','g1','high','t1');
    `);
    const env = { DB: d1(sqlite) } as any;
    const get = (cookie?: string) => app.fetch(new Request('https://app.example/transactions/t1/email', { headers: cookie ? { cookie } : {} }), env);
    expect((await get()).status).toBe(401);
    expect((await get('ep_session=s2')).status).toBe(404);
  });
});
