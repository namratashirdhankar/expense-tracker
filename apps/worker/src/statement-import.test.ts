import { beforeEach, describe, expect, it } from 'vitest';
import app from './app-main';
import {
  analyzeStatement, detectDateFormat, detectMapping, merchantKeysMatch, parseAmountCell, parseCsv, parseStatementDate, MAX_DATA_ROWS, statementImportRequest,
} from './statement-import';
import { d1, migratedSqlite, type Sqlite } from './test-sqlite-d1';

let sqlite: Sqlite;
let db: D1Database;
const env = () => ({ DB: db }) as any;
const call = (path: string, body: unknown, session: string | null = 's1') =>
  app.fetch(new Request('https://app.example' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(session ? { cookie: `ep_session=${session}` } : {}) },
    body: JSON.stringify(body),
  }), env());

const HDFC = [
  'HDFC BANK Ltd.,,,,,,',
  'Account No: XXXX1234,,,,,,',
  'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
  '02/11/26,UPI-SWIGGY-swiggy@ybl-YESB0000001-412345678901-Payment,0000412345678901,02/11/26,"1,240.00",,"10,000.00"',
  '03/11/26,NEFT CR-ACME CORP-SALARY NOV,N123456789,03/11/26,,"2,03,000.00","2,13,000.00"',
  '04/11/26,POS 4242 AMAZON BANGALORE,,04/11/26,999.50,,"2,12,000.50"',
  ',Opening balance,,,,,',
].join('\n');

beforeEach(() => {
  sqlite = migratedSqlite();
  db = d1(sqlite);
  sqlite.exec(`
    INSERT INTO users (id,name,email) VALUES ('u1','One','u1@example.com'),('u2','Two','u2@example.com');
    INSERT INTO sessions (id,user_id,expires_at) VALUES ('s1','u1','2099-01-01T00:00:00Z'),('s2','u2','2099-01-01T00:00:00Z');
    INSERT INTO categories (id,user_id,name,icon,kind) VALUES ('food','u1','Food','🍔','expense'),('shop','u1','Shopping','🛍️','expense');
    INSERT INTO accounts (id,user_id,name,type) VALUES ('acc','u1','HDFC Savings','bank'),('acc2','u2','Theirs','bank');
    INSERT INTO merchant_rules (id,user_id,merchant_key,merchant_name,category_id,subcategory_id,created_at,updated_at)
      VALUES ('r1','u1','amazon','Amazon','shop',NULL,'2026-01-01','2026-01-01');
  `);
});

describe('parsing helpers', () => {
  it('parses quoted CSV with other delimiters', () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n\r\n1,2,3')).toEqual([['a', 'b, c', 'say "hi"'], ['1', '2', '3']]);
    expect(parseCsv('﻿Date;Amount\n01/02/2026;5')).toEqual([['Date', 'Amount'], ['01/02/2026', '5']]);
  });

  it('detects common bank columns', () => {
    expect(detectMapping(['Date', 'Narration', 'Chq./Ref.No.', 'Value Dt', 'Withdrawal Amt.', 'Deposit Amt.', 'Closing Balance']))
      .toEqual({ date: 0, description: 1, debit: 4, credit: 5, balance: 6 });
    expect(detectMapping(['Txn Date', 'Value Date', 'Description', 'Amount (INR)', 'Dr/Cr', 'Balance']))
      .toEqual({ date: 0, description: 2, amount: 3, type: 4, balance: 5 });
    expect(detectMapping(['Posting Date', 'Particulars', 'Debit', 'Credit'])).toEqual({ date: 0, description: 1, debit: 2, credit: 3 });
  });

  it('reads dd/mm/yyyy, yyyy-mm-dd and dd-MMM-yy dates', () => {
    expect(parseStatementDate('05/11/2026', 'dmy')).toBe('2026-11-05');
    expect(parseStatementDate('05/11/26', 'dmy')).toBe('2026-11-05');
    expect(parseStatementDate('11/05/2026', 'mdy')).toBe('2026-11-05');
    expect(parseStatementDate('2026-11-05', 'ymd')).toBe('2026-11-05');
    expect(parseStatementDate('2026-11-05T10:00:00', 'ymd')).toBe('2026-11-05');
    expect(parseStatementDate('05-Nov-26', 'dmony')).toBe('2026-11-05');
    expect(parseStatementDate('5 Sept 2026', 'dmony')).toBe('2026-09-05');
    expect(parseStatementDate('31/02/2026', 'dmy')).toBeNull();
    expect(parseStatementDate('nonsense', 'dmy')).toBeNull();
    expect(detectDateFormat(['2026-01-02', '2026-01-03'])).toBe('ymd');
    expect(detectDateFormat(['01-Jan-26'])).toBe('dmony');
    expect(detectDateFormat(['01/02/2026', '13/02/2026'])).toBe('dmy');
    expect(detectDateFormat(['02/13/2026'])).toBe('mdy');
  });

  it('reads amounts with currency, commas, signs and Dr/Cr suffixes', () => {
    expect(parseAmountCell('₹ 1,240.50')).toEqual({ value: 1240.5, hint: undefined });
    expect(parseAmountCell('(500.00)')).toEqual({ value: -500, hint: undefined });
    expect(parseAmountCell('1,000.00 Dr')).toEqual({ value: 1000, hint: 'debit' });
    expect(parseAmountCell('250 CR')).toEqual({ value: 250, hint: 'credit' });
    // Suffixes glued to the digits (no word boundary) and prefixes.
    expect(parseAmountCell('1,234.50Dr')).toEqual({ value: 1234.5, hint: 'debit' });
    expect(parseAmountCell('500.00CR')).toEqual({ value: 500, hint: 'credit' });
    expect(parseAmountCell('₹500cr.')).toEqual({ value: 500, hint: 'credit' });
    expect(parseAmountCell('Dr 75')).toEqual({ value: 75, hint: 'debit' });
    expect(parseAmountCell('Dr')).toBe('invalid');
    expect(parseAmountCell('-20')).toEqual({ value: -20, hint: undefined });
    expect(parseAmountCell('')).toBeNull();
    expect(parseAmountCell('abc')).toBe('invalid');
  });

  it('matches merchant keys', () => {
    expect(merchantKeysMatch('swiggy', 'swiggy')).toBe(true);
    expect(merchantKeysMatch('swiggy', 'swiggyinstamart')).toBe(true);
    expect(merchantKeysMatch('ab', 'abc')).toBe(false);
    expect(merchantKeysMatch(null, 'x')).toBe(false);
  });
});

describe('analyzeStatement', () => {
  it('finds the header below a preamble, maps rows and skips non-transaction lines', () => {
    const result: any = analyzeStatement(HDFC);
    expect(result.headerRow).toBe(2);
    expect(result.missing).toEqual([]);
    expect(result.dateFormat).toBe('dmy');
    expect(result.skipped).toBe(1);
    expect(result.rows.map((r: any) => [r.date, r.merchant, r.amount, r.type, r.status])).toEqual([
      ['2026-11-02', 'Swiggy', 1240, 'EXPENSE', 'ready'],
      ['2026-11-03', expect.any(String), 203000, 'INCOME', 'ready'],
      ['2026-11-04', 'Amazon', 999.5, 'EXPENSE', 'ready'],
    ]);
  });

  it('reports missing columns with friendly messages and accepts a manual mapping', () => {
    const csv = 'When,What,How much\n2026-11-02,Chai,-20\n2026-11-03,Refund,50';
    const auto: any = analyzeStatement(csv);
    expect(auto.missing).toEqual(['date', 'description', 'amount']);
    expect(auto.messages[0]).toMatch(/couldn't find a date column/);
    const manual: any = analyzeStatement(csv, { mapping: { date: 0, description: 1, amount: 2 } });
    expect(manual.rows.map((r: any) => [r.amount, r.type])).toEqual([[20, 'EXPENSE'], [50, 'INCOME']]);
    const flipped: any = analyzeStatement(csv, { mapping: { date: 0, description: 1, amount: 2 }, amountSign: 'positive-is-expense' });
    expect(flipped.rows.map((r: any) => r.type)).toEqual(['INCOME', 'EXPENSE']);
    expect(analyzeStatement(csv, { mapping: { date: 0, description: 0 } })).toHaveProperty('error');
    expect(analyzeStatement(csv, { mapping: { date: 9 } })).toHaveProperty('error');
  });

  it('uses a Dr/Cr type column and flags unreadable rows', () => {
    const csv = 'Txn Date,Description,Amount,Dr/Cr\n05-Nov-26,Uber trip,320,DR\n06-Nov-26,Cashback,20,CR\n99-Nov-26,Bad date,10,DR\n07-Nov-26,Bad amount,ten,DR';
    const result: any = analyzeStatement(csv);
    expect(result.dateFormat).toBe('dmony');
    expect(result.rows.map((r: any) => [r.type, r.status])).toEqual([['EXPENSE', 'ready'], ['INCOME', 'ready'], ['EXPENSE', 'error'], [null, 'error']]);
    expect(result.rows[2].error).toMatch(/couldn't read the date/);
    expect(result.rows[3].error).toMatch(/couldn't read the amount/);
  });

  it('rejects empty and oversized files', () => {
    expect(analyzeStatement('')).toHaveProperty('error');
    expect(analyzeStatement('Date,Narration,Amount')).toHaveProperty('error');
    const big = 'Date,Narration,Amount\n' + Array.from({ length: MAX_DATA_ROWS + 1 }, (_, i) => `2026-01-01,Row ${i},1`).join('\n');
    expect((analyzeStatement(big) as any).error).toMatch(/at most 2000/);
  });

  it('rejects amounts below one paise, extra decimal places and ambiguous debit/credit rows', () => {
    const csv = 'Date,Description,Debit,Credit\n07/12/2026,Coffee,0.001,\n07/12/2026,Tea,100,50\n07/12/2026,Snack,2.345,\n07/12/2026,Water,0.01,';
    const result: any = analyzeStatement(csv);
    expect(result.rows.map((row: any) => row.status)).toEqual(['error', 'error', 'error', 'ready']);
  });
});

describe('statement import routes', () => {
  it('does not confuse credits with payments of the same amount to the same merchant', async () => {
    sqlite.exec("INSERT INTO transactions (id,user_id,amount,type,review_status,description,merchant,merchant_key,occurred_at,created_at,updated_at) VALUES ('original','u1',100,'EXPENSE','APPROVED','Coffee','Coffee','coffee','2026-12-07T10:00:00Z','x','x')");
    const csv = 'Date,Description,Debit,Credit\n07/12/2026,Coffee,,100';
    const preview: any = await (await call('/import/statement/preview', { csv })).json();
    expect(preview.rows).toMatchObject([{ type: 'INCOME', status: 'ready' }]);
  });
  it('requires a session and a JSON body, and caps the file size', async () => {
    expect((await call('/import/statement/preview', { csv: HDFC }, null)).status).toBe(401);
    expect((await call('/import/statement/preview', { csv: '' })).status).toBe(400);
    expect((await call('/import/statement/preview', { csv: 'x'.repeat(1_000_001) })).status).toBe(413);
  });

  it('previews with duplicates across sources, then imports to the Review Inbox', async () => {
    // A Gmail import of the same Swiggy payment one day later, and an unrelated transaction of another user.
    sqlite.exec(`
      INSERT INTO transactions (id,user_id,amount,type,review_status,description,merchant,merchant_key,occurred_at,created_at,updated_at)
        VALUES ('gm','u1',1240,'EXPENSE','APPROVED','Swiggy order','Swiggy','swiggy','2026-11-03T08:00:00Z','x','x'),
               ('other','u2',999.5,'EXPENSE','APPROVED','Amazon','Amazon','amazon','2026-11-04T08:00:00Z','x','x');
      INSERT INTO imported_messages (id,user_id,provider,provider_message_id,confidence,transaction_id) VALUES ('m','u1','gmail','g1','high','gm');
    `);
    const preview: any = await (await call('/import/statement/preview', { csv: HDFC, fileName: 'nov.csv' })).json();
    expect(preview.summary).toEqual({ total: 3, ready: 2, duplicates: 1, errors: 0, skipped: 1 });
    const dup = preview.rows.find((r: any) => r.status === 'duplicate');
    expect(dup.duplicateOf).toMatchObject({ id: 'gm', source: 'Gmail' });

    expect((await call('/import/statement/commit', { csv: HDFC, accountId: 'acc2' })).status).toBe(400); // not their account

    const commit = await call('/import/statement/commit', { csv: HDFC, fileName: 'nov.csv', accountId: 'acc' });
    expect(commit.status).toBe(201);
    expect(await commit.json()).toMatchObject({ imported: 2, skippedDuplicates: 1, skippedErrors: 0 });
    const rows = sqlite.prepare(`SELECT t.*, im.provider, im.sender FROM transactions t JOIN imported_messages im ON im.transaction_id = t.id
      WHERE t.user_id = 'u1' AND im.provider = 'csv' ORDER BY t.occurred_at`).all() as any[];
    expect(rows.map(r => [r.review_status, r.type, r.amount, r.merchant, r.account_id, r.occurred_at])).toEqual([
      ['PENDING', 'INCOME', 203000, expect.any(String), 'acc', '2026-11-03T12:00:00.000Z'],
      ['PENDING', 'EXPENSE', 999.5, 'Amazon', 'acc', '2026-11-04T12:00:00.000Z'],
    ]);
    // Merchant rule applied (Amazon -> Shopping) and the raw narration kept.
    expect(rows[1]).toMatchObject({ category_id: 'shop', category_source: 'rule', merchant_raw: 'POS 4242 AMAZON BANGALORE', sender: 'CSV statement · nov.csv' });

    // They show up in the Review Inbox.
    const review: any[] = await (await app.fetch(new Request('https://app.example/review', { headers: { cookie: 'ep_session=s1' } }), env())).json();
    expect(review.map(r => r.amount).sort((a, b) => a - b)).toEqual([999.5, 203000]);

    // Re-importing the same file: everything is now a duplicate, so nothing is imported unless included anyway.
    const again: any = await (await call('/import/statement/preview', { csv: HDFC })).json();
    expect(again.summary.duplicates).toBe(3);
    expect((await call('/import/statement/commit', { csv: HDFC })).status).toBe(400);
    const forced: any = await (await call('/import/statement/commit', { csv: HDFC, includeDuplicateLines: [dup.line] })).json();
    expect(forced.imported).toBe(1);
  });

  it('is idempotent per importId: a repeated or concurrent commit adds nothing', async () => {
    const importId = '7f1c9a4e-2b1d-4c3e-9a8f-0123456789ab';
    const statementsBefore = sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = 'u1'").get() as any;
    // Two submits racing past the "already imported?" check: the batch guard still inserts each line once.
    const [a, b] = await Promise.all([
      call('/import/statement/commit', { csv: HDFC, importId }), call('/import/statement/commit', { csv: HDFC, importId }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const loser: any = await (a.status === 409 ? a : b).json();
    expect(loser).toMatchObject({ imported: 0, error: expect.stringMatching(/already been imported/) });
    const count = () => (sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE user_id = 'u1'").get() as any).n - statementsBefore.n;
    expect(count()).toBe(3);
    // A later retry with every line forced in is rejected up front.
    const retry = await call('/import/statement/commit', { csv: HDFC, importId, includeDuplicateLines: [1, 2, 3, 4, 5, 6] });
    expect(retry.status).toBe(409);
    expect(count()).toBe(3);
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM imported_messages WHERE provider = 'csv' AND provider_message_id LIKE ?").get(importId + ':%') as any).n).toBe(3);
    // A malformed id is refused rather than used as a key.
    expect((await call('/import/statement/commit', { csv: HDFC, importId: 'x\'; --' })).status).toBe(400);
  });

  it('loads merchant rules with one query per import, however many merchants', async () => {
    const queries: string[] = [];
    const counting = new Proxy(db, { get: (target: any, key) => key === 'prepare' ? (sql: string) => { queries.push(sql); return target.prepare(sql); } : target[key] });
    const csv = 'Date,Narration,Amount\n' + Array.from({ length: 300 }, (_, i) => `2026-10-${String(1 + (i % 28)).padStart(2, '0')},Merchant${i} Store,-${i + 1}`).join('\n');
    const res = await statementImportRequest(new Request('https://app.example/import/statement/commit', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ csv, importId: 'aaaaaaaa-0000-4000-8000-000000000300' }),
    }), counting, 'u1');
    expect(res.status).toBe(201);
    expect(((await res.json()) as any).imported).toBe(300);
    expect(queries.filter(q => q.includes('merchant_rules')).length).toBe(1);
    expect(queries.length).toBeLessThan(15);
  });

  it('can exclude rows from the import', async () => {
    const preview: any = await (await call('/import/statement/preview', { csv: HDFC })).json();
    const res: any = await (await call('/import/statement/commit', { csv: HDFC, excludeLines: [preview.rows[1].line] })).json();
    expect(res).toMatchObject({ imported: 2, excluded: 1 });
  });
});
