// CSV bank/card statement import with column mapping, preview and cross-source duplicate detection.
//
// The browser uploads the CSV text; all parsing, validation and duplicate checks happen here so the preview and the
// final import always agree. Imported rows land in the Review Inbox as PENDING, like Gmail imports: the merchant is
// normalized (merchant.ts), the user's merchant rules pre-fill the category, and an imported_messages row records the
// source (provider 'csv') so the Review card can show where the row came from.
//
// Routes (session required):
//   POST /import/statement/preview { csv, fileName?, mapping?, dateFormat?, amountSign? }
//   POST /import/statement/commit  { ...same, accountId?, includeDuplicateLines?: number[], excludeLines?: number[] }
import { normalizeMerchant } from './merchant';
import { ensureMerchantKeys, loadRuleMatcher } from './merchant-rules';
import { categoryForMerchant, type CategoryChoice } from './categorize';
import { istDateSql } from './ist';

type Row = Record<string, any>;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export const MAX_CSV_CHARS = 1_000_000; // ~1 MB of text
export const MAX_DATA_ROWS = 2000;
const MAX_AMOUNT = 1_000_000_000;

export const FIELDS = ['date', 'description', 'debit', 'credit', 'amount', 'type', 'balance'] as const;
export type Field = typeof FIELDS[number];
export type Mapping = Partial<Record<Field, number | null>>;
export const DATE_FORMATS = ['dmy', 'mdy', 'ymd', 'dmony'] as const;
export type DateFormat = typeof DATE_FORMATS[number];
export type AmountSign = 'negative-is-expense' | 'positive-is-expense';

// ---------------------------------------------------------------------------------------------------------------
// CSV parsing

function detectDelimiter(text: string) {
  const sample = text.split(/\r?\n/).filter(line => line.trim()).slice(0, 15);
  let best = ',', bestScore = 0;
  for (const delimiter of [',', ';', '\t', '|']) {
    const counts = sample.map(line => line.split(delimiter).length - 1);
    const score = counts.filter(n => n > 0).length * 100 + counts.reduce((a, b) => a + b, 0);
    if (score > bestScore) { best = delimiter; bestScore = score; }
  }
  return best;
}

/** RFC 4180-style CSV: quoted fields, escaped quotes, CRLF/LF, auto-detected delimiter. Blank rows are dropped. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, '');
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field.trim() === '') { quoted = true; field = ''; }
    else if (ch === delimiter) { row.push(field.trim()); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim()); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field.trim()); rows.push(row); }
  return rows.filter(r => r.some(cell => cell !== ''));
}

// ---------------------------------------------------------------------------------------------------------------
// Column detection

const normHeader = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Checked in this order so that e.g. "Closing Balance" is never taken as an amount and "Dr/Cr" is not a debit column.
const HEADER_PATTERNS: [Field, RegExp[]][] = [
  ['type', [/^(dr cr|cr dr|debit credit|credit debit|d c|c d|dr cr indicator|transaction type|txn type|type)$/]],
  ['balance', [/\bbalance\b/, /\bclosing bal\b/, /^bal$/]],
  ['date', [/^(transaction|txn|tran|trans) (date|dt)\b/, /^date$/, /^(posting|post|booking) date$/, /\bdate\b/, /^(value dt|value date)$/]],
  ['description', [/\bnarration\b/, /\bdescription\b/, /\bparticulars\b/, /\b(transaction )?details\b/, /\bremarks?\b/, /\bmerchant\b/, /\bpayee\b/]],
  ['debit', [/\b(debit|debits|withdrawal|withdrawals|paid out|money out)\b/, /^dr( amount| amt)?( inr)?$/]],
  ['credit', [/\b(credit|credits|deposit|deposits|paid in|money in)\b/, /^cr( amount| amt)?( inr)?$/]],
  ['amount', [/\b(amount|amt)\b/]],
];

export function detectMapping(headers: string[]): Mapping {
  const normalized = headers.map(normHeader);
  const used = new Set<number>();
  const mapping: Mapping = {};
  for (const [field, patterns] of HEADER_PATTERNS) {
    for (const pattern of patterns) {
      const index = normalized.findIndex((h, i) => !used.has(i) && h && pattern.test(h));
      if (index >= 0) { mapping[field] = index; used.add(index); break; }
    }
  }
  return mapping;
}

/** Banks often put account details above the table: the header is the first row that looks like one. */
export function findHeaderRow(rows: string[][]) {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const m = detectMapping(rows[i]);
    if (m.date != null && (m.description != null || m.amount != null || m.debit != null || m.credit != null)) return i;
  }
  return 0;
}

export function missingFields(mapping: Mapping) {
  const missing: string[] = [];
  if (mapping.date == null) missing.push('date');
  if (mapping.description == null) missing.push('description');
  if (mapping.amount == null && mapping.debit == null && mapping.credit == null) missing.push('amount');
  return missing;
}

const MISSING_MESSAGES: Record<string, string> = {
  date: "We couldn't find a date column — pick it below.",
  description: "We couldn't find a description or narration column — pick it below.",
  amount: "We couldn't find the amount — pick the Debit and Credit columns, or a single Amount column, below.",
};

// ---------------------------------------------------------------------------------------------------------------
// Dates and amounts

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

function validDate(y: number, m: number, d: number) {
  if (y < 100) y += y >= 70 ? 1900 : 2000;
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** Parses a statement date into YYYY-MM-DD, or null. Trailing times ("12/03/2026 10:22") are ignored. */
export function parseStatementDate(raw: string, format: DateFormat): string | null {
  const value = String(raw || '').trim();
  if (format === 'ymd') {
    const m = value.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|[\sT])/);
    return m ? validDate(+m[1], +m[2], +m[3]) : null;
  }
  if (format === 'dmony') {
    const m = value.match(/^(\d{1,2})[-/. ]+([A-Za-z]{3,9})[-/., ]+(\d{2}|\d{4})(?:$|[\s,])/);
    const month = m ? MONTHS[m[2].toLowerCase().slice(0, m[2].toLowerCase().startsWith('sept') ? 4 : 3)] : undefined;
    return m && month ? validDate(+m[3], month, +m[1]) : null;
  }
  const m = value.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?:$|[\s,T])/);
  if (!m) return null;
  return format === 'dmy' ? validDate(+m[3], +m[2], +m[1]) : validDate(+m[3], +m[1], +m[2]);
}

/** Picks the format that reads the most sample dates. Ties between dd/mm and mm/dd go to dd/mm (Indian banks). */
export function detectDateFormat(samples: string[]): DateFormat {
  const values = samples.filter(Boolean).slice(0, 200);
  let best: DateFormat = 'dmy', bestCount = -1;
  for (const format of ['dmy', 'ymd', 'dmony', 'mdy'] as DateFormat[]) {
    const count = values.filter(v => parseStatementDate(v, format)).length;
    if (count > bestCount) { best = format; bestCount = count; }
  }
  return best;
}

/** "1,234.50", "₹ 1,234.50 Dr", "(500.00)", "-20" -> value and an optional direction hint; null when empty. */
export function parseAmountCell(raw: string): { value: number; hint?: 'debit' | 'credit' } | null | 'invalid' {
  let value = String(raw || '').trim();
  if (!value || /^[-–—]$/.test(value)) return null;
  let hint: 'debit' | 'credit' | undefined;
  // Lookarounds, not \b: a suffix glued to the digits ("1,234.50Dr", "500.00CR") has no word boundary.
  const suffix = value.match(/(?<![a-z])(dr|cr|debit|credit)\.?$/i);
  const prefix = suffix ? null : value.match(/^(dr|cr)\.?(?![a-z])/i);
  const dir = suffix || prefix;
  if (dir) {
    hint = dir[1].toLowerCase().startsWith('d') ? 'debit' : 'credit';
    value = (suffix ? value.slice(0, suffix.index) : value.slice(prefix![0].length)).trim();
  }
  let negative = false;
  if (/^\(.*\)$/.test(value)) { negative = true; value = value.slice(1, -1); }
  value = value.replace(/(?:₹|rs\.?|inr|\$|€|£)/gi, '').replace(/[,\s]/g, '');
  if (value.startsWith('-')) { negative = !negative; value = value.slice(1); }
  else if (value.startsWith('+')) value = value.slice(1);
  if (value.endsWith('-')) { negative = !negative; value = value.slice(0, -1); }
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(value)) return 'invalid';
  const number = Number(value);
  return { value: negative ? -number : number, hint };
}

function typeFromCell(raw: string): 'debit' | 'credit' | null {
  const v = String(raw || '').trim().toLowerCase();
  if (/^(dr|d|debit|withdrawal|debited|out|purchase|payment out)\.?$/.test(v)) return 'debit';
  if (/^(cr|c|credit|deposit|credited|in|refund)\.?$/.test(v)) return 'credit';
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Statement rows

export type StatementRow = {
  line: number; // 1-based line in the CSV (data rows only; blank lines are skipped)
  date: string | null;
  description: string;
  merchant: string;
  merchantKey: string;
  amount: number | null;
  type: 'EXPENSE' | 'INCOME' | null;
  balance: number | null;
  status: 'ready' | 'duplicate' | 'error';
  error?: string;
  duplicateOf?: { id: string; description: string; merchant: string | null; occurredAt: string; amount: number; source: string };
};

export type ParseOptions = { mapping?: unknown; dateFormat?: unknown; amountSign?: unknown };

function cleanMapping(input: unknown, columnCount: number): Mapping | { error: string } {
  if (input == null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Column mapping is invalid.' };
  const mapping: Mapping = {};
  const used = new Set<number>();
  for (const field of FIELDS) {
    const value = (input as Record<string, unknown>)[field];
    if (value === null || value === undefined || value === '') continue;
    const index = Number(value);
    if (!Number.isInteger(index) || index < 0 || index >= columnCount) return { error: `The ${field} column is not in this file.` };
    if (used.has(index)) return { error: 'Each column can only be used once. Check the column choices.' };
    used.add(index);
    mapping[field] = index;
  }
  return mapping;
}

export function analyzeStatement(csv: string, options: ParseOptions = {}) {
  const table = parseCsv(csv);
  if (!table.length) return { error: 'This file is empty. Export the statement again as CSV and upload it.' } as const;
  const headerRow = findHeaderRow(table);
  const headers = table[headerRow].map((h, i) => h || `Column ${i + 1}`);
  const dataRows = table.slice(headerRow + 1);
  if (!dataRows.length) return { error: 'We found the column headings but no transactions below them.' } as const;
  if (dataRows.length > MAX_DATA_ROWS) return { error: `This file has ${dataRows.length} rows. Import at most ${MAX_DATA_ROWS} rows at a time — split the statement by month.` } as const;

  const detected = detectMapping(headers);
  const explicit = options.mapping != null;
  const cleaned = cleanMapping(options.mapping, headers.length);
  if ('error' in cleaned) return { error: cleaned.error } as const;
  const mapping = explicit ? cleaned : detected;

  const dateSamples = mapping.date == null ? [] : dataRows.map(r => r[mapping.date!] || '');
  const detectedDateFormat = detectDateFormat(dateSamples);
  const dateFormat: DateFormat = DATE_FORMATS.includes(options.dateFormat as DateFormat) ? options.dateFormat as DateFormat : detectedDateFormat;
  const amountSign: AmountSign = options.amountSign === 'positive-is-expense' ? 'positive-is-expense' : 'negative-is-expense';
  const missing = missingFields(mapping);
  const base = {
    headers, headerRow, mapping, detected: { mapping: detected, dateFormat: detectedDateFormat }, dateFormat, amountSign,
    missing, messages: missing.map(field => MISSING_MESSAGES[field]),
    sample: dataRows.slice(0, 5),
  };
  if (missing.length) return { ...base, rows: [] as StatementRow[], skipped: 0 };

  const rows: StatementRow[] = [];
  let skipped = 0;
  dataRows.forEach((cells, i) => {
    const cell = (field: Field) => (mapping[field] == null ? '' : cells[mapping[field]!] || '');
    let amount: number | null = null;
    let direction: 'debit' | 'credit' | null = null;
    let amountError = '';
    if (mapping.debit != null || mapping.credit != null) {
      const debit = parseAmountCell(cell('debit'));
      const credit = parseAmountCell(cell('credit'));
      if (debit === 'invalid' || credit === 'invalid') amountError = `We couldn't read the amount "${(debit === 'invalid' ? cell('debit') : cell('credit')).slice(0, 30)}".`;
      else if (debit && credit && debit.value !== 0 && credit.value !== 0) amountError = 'Both debit and credit contain amounts. Correct this row before importing.';
      else if (debit && Math.abs(debit.value) > 0) { amount = Math.abs(debit.value); direction = debit.value < 0 ? 'credit' : 'debit'; }
      else if (credit && Math.abs(credit.value) > 0) { amount = Math.abs(credit.value); direction = credit.value < 0 ? 'debit' : 'credit'; }
      else if (mapping.amount != null) {
        const single = parseAmountCell(cell('amount'));
        if (single === 'invalid') amountError = `We couldn't read the amount "${cell('amount').slice(0, 30)}".`;
        else if (single && single.value !== 0) { amount = Math.abs(single.value); direction = single.hint || typeFromCell(cell('type')) || ((single.value < 0) === (amountSign === 'negative-is-expense') ? 'debit' : 'credit'); }
      }
    } else {
      const single = parseAmountCell(cell('amount'));
      if (single === 'invalid') amountError = `We couldn't read the amount "${cell('amount').slice(0, 30)}".`;
      else if (single && single.value !== 0) {
        amount = Math.abs(single.value);
        direction = typeFromCell(cell('type')) || single.hint || ((single.value < 0) === (amountSign === 'negative-is-expense') ? 'debit' : 'credit');
      }
    }
    // Lines without any amount (opening balance, totals, page footers) are not transactions.
    if (amount == null && !amountError) { skipped++; return; }

    const rawDate = cell('date');
    const date = parseStatementDate(rawDate, dateFormat);
    const description = cell('description').replace(/\s+/g, ' ').trim().slice(0, 200);
    const merchant = normalizeMerchant(description);
    const balance = parseAmountCell(cell('balance'));
    const row: StatementRow = {
      line: headerRow + 2 + i, date, description, merchant: merchant.name || description.slice(0, 60), merchantKey: merchant.key,
      amount: amount == null ? null : Math.round(amount * 100) / 100, type: direction === 'credit' ? 'INCOME' : direction === 'debit' ? 'EXPENSE' : null,
      balance: balance && balance !== 'invalid' ? balance.value : null, status: 'ready',
    };
    if (amountError) row.error = amountError;
    else if (amount != null && (!Number.isFinite(amount) || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-7 || row.amount! <= 0)) row.error = 'Amount must be positive with at most two decimal places.';
    else if (!date) row.error = rawDate ? `We couldn't read the date "${rawDate.slice(0, 30)}". Try another date format.` : 'This row has no date.';
    else if (!description) row.error = 'This row has no description.';
    else if (row.amount! > MAX_AMOUNT) row.error = 'This amount looks too large.';
    if (row.error) row.status = 'error';
    rows.push(row);
  });
  return { ...base, rows, skipped };
}

// ---------------------------------------------------------------------------------------------------------------
// Duplicate detection across sources (Gmail, manual, earlier statements)

const dayNumber = (iso: string) => Math.floor(Date.parse(iso.slice(0, 10) + 'T00:00:00Z') / 86_400_000);

/** Same merchant: equal keys, or one key extends the other ("swiggy" vs "swiggyinstamart") when both are meaningful. */
export function merchantKeysMatch(a: string | null | undefined, b: string | null | undefined) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

/** Flags rows that match an existing transaction by amount, date (±1 day) and merchant. Each existing one matches once. */
export async function markDuplicates(db: D1Database, userId: string, rows: StatementRow[]) {
  const candidates = rows.filter(r => r.status === 'ready' && r.date);
  if (!candidates.length) return rows;
  await ensureMerchantKeys(db, userId);
  const days = candidates.map(r => dayNumber(r.date!));
  const from = new Date((Math.min(...days) - 1) * 86_400_000).toISOString().slice(0, 10);
  const to = new Date((Math.max(...days) + 1) * 86_400_000).toISOString().slice(0, 10);
  const existing = (await db.prepare(`
    SELECT t.id, t.amount, t.type, t.description, t.merchant, t.merchant_key, t.occurred_at, ${istDateSql('t.occurred_at')} AS occurred_day, im.provider
    FROM transactions t LEFT JOIN imported_messages im ON im.transaction_id = t.id
    WHERE t.user_id = ? AND ${istDateSql('t.occurred_at')} BETWEEN ? AND ?
    ORDER BY t.occurred_at
  `).bind(userId, from, to).all<Row>()).results;
  const used = new Set<string>();
  for (const row of candidates) {
    const day = dayNumber(row.date!);
    const match = existing.find(tx => !used.has(tx.id)
      && (tx.type === row.type || tx.type === 'FRIEND_EXPENSE' && row.type === 'EXPENSE')
      && Math.abs(Number(tx.amount) - row.amount!) < 0.005
      && Math.abs(dayNumber(String(tx.occurred_day)) - day) <= 1
      && merchantKeysMatch(tx.merchant_key, row.merchantKey));
    if (match) {
      used.add(match.id);
      row.status = 'duplicate';
      row.duplicateOf = {
        id: match.id, description: match.description, merchant: match.merchant || null, occurredAt: match.occurred_at, amount: Number(match.amount),
        source: match.provider === 'gmail' ? 'Gmail' : match.provider === 'csv' ? 'an earlier statement' : 'added manually',
      };
    }
  }
  return rows;
}

function summarize(rows: StatementRow[], skipped: number) {
  return {
    total: rows.length,
    ready: rows.filter(r => r.status === 'ready').length,
    duplicates: rows.filter(r => r.status === 'duplicate').length,
    errors: rows.filter(r => r.status === 'error').length,
    skipped,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Import

const lineList = (value: unknown) => new Set(Array.isArray(value) ? value.map(Number).filter(Number.isInteger) : []);

/** A client-supplied import id (one per preview) makes a retried or double-submitted commit idempotent. */
export const IMPORT_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/;
const COMMIT_CHUNK_ROWS = 400;

export async function commitStatement(db: D1Database, userId: string, rows: StatementRow[], options: { fileName: string; accountId: string | null; includeDuplicateLines: Set<number>; excludeLines: Set<number>; importId?: string }) {
  const chosen = rows.filter(r => !options.excludeLines.has(r.line)
    && (r.status === 'ready' || (r.status === 'duplicate' && options.includeDuplicateLines.has(r.line))));
  const importId = options.importId || crypto.randomUUID();
  const now = new Date().toISOString();
  const sender = `CSV statement · ${options.fileName}`.slice(0, 200);
  // One query for all rules, matched in memory (D1 free plan allows 50 queries per invocation).
  const ruleFor = await loadRuleMatcher(db, userId);
  const categories = (await db.prepare('SELECT id, name, kind FROM categories WHERE user_id = ? AND archived = 0').bind(userId).all<CategoryChoice>()).results;
  const payload = chosen.map(row => {
    const rule = ruleFor(row.merchantKey, row.type!);
    // No rule: let the merchant name pick one of the user's categories (left uncategorized when nothing fits).
    const guess = rule ? null : categoryForMerchant(categories, row.merchant, row.description, row.type!);
    return {
      tx: crypto.randomUUID(), msg: crypto.randomUUID(), ref: `${importId}:${row.line}`,
      amount: row.amount, type: row.type, description: row.description, merchant: row.merchant || row.description, key: row.merchantKey,
      at: `${row.date}T12:00:00.000Z`, category: rule?.categoryId || guess?.id || null, subcategory: rule?.subcategoryId || null,
      source: rule ? 'rule' : null, confidence: rule || guess ? 'high' : 'medium',
    };
  });
  // Rows travel as one JSON parameter, so an import is two statements per chunk regardless of its size. Both run in
  // one D1 batch (a transaction): a row whose provider_message_id (importId:line) already exists is skipped, and its
  // imported_messages row is only written for a transaction this batch created, so a repeat commit adds nothing.
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < payload.length; i += COMMIT_CHUNK_ROWS) {
    const chunk = JSON.stringify(payload.slice(i, i + COMMIT_CHUNK_ROWS));
    statements.push(db.prepare(`
      INSERT INTO transactions (
        id, user_id, amount, currency, type, review_status, description,
        merchant, merchant_raw, merchant_key, occurred_at, category_id, subcategory_id, category_source,
        account_id, note, created_at, updated_at
      )
      SELECT j.value ->> '$.tx', ?1, j.value ->> '$.amount', 'INR', j.value ->> '$.type', 'PENDING', j.value ->> '$.description',
        j.value ->> '$.merchant', j.value ->> '$.description', j.value ->> '$.key', j.value ->> '$.at',
        j.value ->> '$.category', j.value ->> '$.subcategory', j.value ->> '$.source',
        ?3, 'Imported from CSV statement', ?4, ?4
      FROM json_each(?2) j
      WHERE NOT EXISTS (SELECT 1 FROM imported_messages im WHERE im.user_id = ?1 AND im.provider = 'csv' AND im.provider_message_id = j.value ->> '$.ref')
      RETURNING id
    `).bind(userId, chunk, options.accountId, now));
    statements.push(db.prepare(`
      INSERT INTO imported_messages (id, user_id, provider, provider_message_id, sender, subject, confidence, transaction_id)
      SELECT j.value ->> '$.msg', ?1, 'csv', j.value ->> '$.ref', ?3, j.value ->> '$.description', j.value ->> '$.confidence', j.value ->> '$.tx'
      FROM json_each(?2) j
      WHERE EXISTS (SELECT 1 FROM transactions t WHERE t.id = j.value ->> '$.tx' AND t.user_id = ?1)
      ON CONFLICT DO NOTHING
    `).bind(userId, chunk, sender));
  }
  let imported = 0;
  if (statements.length) {
    const results = await db.batch(statements);
    for (let i = 0; i < results.length; i += 2) imported += (results[i]?.results || []).length;
  }
  return {
    importId,
    imported,
    alreadyImported: chosen.length - imported,
    skippedDuplicates: rows.filter(r => r.status === 'duplicate' && !chosen.includes(r)).length,
    skippedErrors: rows.filter(r => r.status === 'error').length,
    excluded: rows.filter(r => r.status === 'ready' && options.excludeLines.has(r.line)).length,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Routing

const ALREADY_IMPORTED = 'This statement has already been imported.';
// importId is [A-Za-z0-9-] only, so this prefix range over UNIQUE(user_id, provider, provider_message_id) is exact.
const importSeen = (db: D1Database, userId: string, importId: string) => db.prepare(`SELECT 1 FROM imported_messages
  WHERE user_id = ?1 AND provider = 'csv' AND provider_message_id >= ?2 || ':' AND provider_message_id < ?2 || ';' LIMIT 1`)
  .bind(userId, importId).first().then(Boolean);

export const isStatementImportPath = (path: string) => path === '/import/statement/preview' || path === '/import/statement/commit';

export async function statementImportRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method.toUpperCase() !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if ((request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() !== 'application/json') return json({ error: 'Expected a JSON body.' }, 415);
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_CSV_CHARS * 2 + 10_000) return json({ error: 'This file is too large. Upload a CSV under 1 MB.' }, 413);
  const body: any = await request.json().catch(() => null);
  if (!body || typeof body.csv !== 'string' || !body.csv.trim()) return json({ error: 'Choose a CSV file to upload.' }, 400);
  if (body.csv.length > MAX_CSV_CHARS) return json({ error: 'This file is too large. Upload a CSV under 1 MB.' }, 413);
  const fileName = String(body.fileName || 'statement.csv').replace(/[\r\n]/g, ' ').slice(0, 120);

  const analysis = analyzeStatement(body.csv, { mapping: body.mapping, dateFormat: body.dateFormat, amountSign: body.amountSign });
  if ('error' in analysis) return json({ error: analysis.error }, 400);
  let importId: string | undefined;
  if (path === '/import/statement/commit' && body.importId != null) {
    importId = String(body.importId);
    if (!IMPORT_ID_PATTERN.test(importId)) return json({ error: 'Invalid import id. Preview the file again.' }, 400);
    if (await importSeen(db, userId, importId)) return json({ error: ALREADY_IMPORTED, importId, imported: 0 }, 409);
  }
  const rows = await markDuplicates(db, userId, analysis.rows);

  if (path === '/import/statement/preview') {
    return json({ fileName, ...analysis, rows, summary: summarize(rows, analysis.skipped) });
  }

  // Commit
  if (analysis.missing.length) return json({ error: analysis.messages[0], missing: analysis.missing }, 400);
  let accountId: string | null = null;
  if (body.accountId) {
    accountId = String(body.accountId);
    const account = await db.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ? AND active = 1').bind(accountId, userId).first<Row>();
    if (!account) return json({ error: 'Payment account not found.' }, 400);
  }
  const result = await commitStatement(db, userId, rows, {
    fileName, accountId, includeDuplicateLines: lineList(body.includeDuplicateLines), excludeLines: lineList(body.excludeLines), importId,
  });
  // A concurrent identical commit won the race (its rows may even have made these look like duplicates).
  if (!result.imported && importId && (result.alreadyImported || await importSeen(db, userId, importId))) return json({ error: ALREADY_IMPORTED, ...result }, 409);
  if (!result.imported) return json({ error: 'There are no rows to import. Include at least one row.', ...result }, 400);
  return json(result, 201);
}
