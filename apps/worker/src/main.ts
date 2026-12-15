import app from './index';
import { normalizeMerchant } from './merchant';
import { findRule } from './merchant-rules';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
}

type Row = Record<string, any>;
type AuthUser = { id: string; name: string; email: string; picture?: string | null };

function cookieValue(request: Request, name: string) {
  const cookie = request.headers.get('cookie') || '';
  for (const part of cookie.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return null;
}

async function currentUser(request: Request, env: Env): Promise<AuthUser | null> {
  const sessionId = cookieValue(request, 'ep_session');
  if (!sessionId) return null;
  const row = await env.DB.prepare(`
    SELECT u.id, u.name, u.email, ua.picture_url AS picture
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN user_auth ua ON ua.user_id = u.id
    WHERE s.id = ? AND s.expires_at > ?
  `).bind(sessionId, new Date().toISOString()).first<Row>();
  return row ? { id: row.id, name: row.name, email: row.email, picture: row.picture } : null;
}

function base64ToBytes(value: string) {
  const raw = atob(value);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

async function encryptionKey(env: Env) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.TOKEN_ENCRYPTION_KEY));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['decrypt']);
}

async function decryptSecret(env: Env, ciphertext: string, iv: string) {
  const key = await encryptionKey(env);
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64ToBytes(iv) },
    key,
    base64ToBytes(ciphertext),
  );
  return new TextDecoder().decode(decrypted);
}

async function getFreshAccessToken(env: Env, userId: string) {
  const auth = await env.DB.prepare(
    'SELECT refresh_token_ciphertext, refresh_token_iv FROM user_auth WHERE user_id = ?',
  ).bind(userId).first<Row>();
  if (!auth?.refresh_token_ciphertext || !auth?.refresh_token_iv) {
    throw new Error('Gmail is not connected. Sign in with Google again.');
  }

  const refreshToken = await decryptSecret(env, auth.refresh_token_ciphertext, auth.refresh_token_iv);
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  const body: any = await response.json();
  if (!response.ok || !body.access_token) {
    // invalid_grant: Google revoked or expired the refresh token. Apps in Google's "Testing" mode lose it after 7 days.
    if (body.error === 'invalid_grant') throw new Error('Gmail access has expired. Sign out and sign in with Google again to reconnect Gmail.');
    throw new Error(body.error_description || 'Unable to refresh Google access');
  }
  return body.access_token as string;
}

function decodeBase64Url(value?: string) {
  if (!value) return '';
  let normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  normalized += '='.repeat((4 - normalized.length % 4) % 4);
  try {
    const raw = atob(normalized);
    return new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0)));
  } catch {
    return '';
  }
}

function stripHtml(value: string) {
  return value
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&#8377;/gi, '₹')
    .replace(/\s+/g, ' ');
}

function gmailBody(payload: any): string {
  if (!payload) return '';
  const chunks: string[] = [];
  if (payload.body?.data) {
    const decoded = decodeBase64Url(payload.body.data);
    chunks.push(payload.mimeType === 'text/html' ? stripHtml(decoded) : decoded);
  }
  for (const part of Array.isArray(payload.parts) ? payload.parts : []) {
    chunks.push(gmailBody(part));
  }
  return chunks.filter(Boolean).join('\n');
}

function header(payload: any, name: string) {
  return (payload?.headers || []).find(
    (h: any) => String(h.name).toLowerCase() === name.toLowerCase(),
  )?.value || '';
}

function extractAmount(text: string) {
  const patterns = [
    /(?:₹|INR|Rs\.?|INR\.)\s*[:=-]?\s*([\d,]+(?:\.\d{1,2})?)/i,
    /(?:amount|amt)\s*(?:of|is|:|-)?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+(?:\.\d{1,2})?)/i,
    /(?:debited|credited|spent|paid|payment|purchase)\s+(?:by|of|for)?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) {
      const amount = Number(match[1].replaceAll(',', ''));
      if (Number.isFinite(amount) && amount > 0) return amount;
    }
  }
  return null;
}

function inferType(text: string) {
  const lower = text.toLowerCase();
  if (/credited|credit of|salary|refund|reversal|cashback|received|deposited/.test(lower)) return 'INCOME';
  if (/debited|debit of|spent|purchase|paid|payment|withdrawn|withdrawal|upi|pos|card txn|card transaction/.test(lower)) return 'EXPENSE';
  return null;
}

// Only bank and card-issuer email is imported. The check uses the sender's email domain (not the display name,
// which anyone can set): Indian bank domains, card issuers, and any *.bank.in domain (reserved for banks by RBI).
const BANK_DOMAIN = /(^|\.)(hdfcbank|axisbank|axis\.bank|canarabank|icicibank|sbi|onlinesbi|kotak|kotakbank|idfcfirstbank|idfcbank|indusind|yesbank|bankofbaroda|bobfinancial|pnb|pnbindia|unionbankofindia|unionbank|federalbank|rblbank|aubank|americanexpress|aexp|dinersclub|citi|citibank|hsbc|dbs|bankofmaharashtra|mahabank|sbmbank|idbibank|indianbank|centralbankofindia|iob|ucobank|bandhanbank|equitasbank|ujjivansfb|dcbbank|kvb|karnatakabank|southindianbank|jkbank|csb|tmb)\.|\.bank\.in$|(^|\.)sc\.com$/;

export function senderDomain(sender: string) {
  const address = (sender.match(/<([^>]+)>/)?.[1] || sender).trim().toLowerCase();
  const at = address.lastIndexOf('@');
  return at >= 0 ? address.slice(at + 1).replace(/[^a-z0-9.-]/g, '') : '';
}

export function isBankSender(sender: string) {
  const domain = senderDomain(sender);
  return Boolean(domain) && BANK_DOMAIN.test(domain);
}

function isBankTransactionContent(text: string) {
  const lower = text.toLowerCase();
  const hasTransactionAction = /debited|credited|debit of|credit of|spent|withdrawn|withdrawal|cash withdrawal|purchase|pos|upi|imps|neft|rtgs|fund transfer|bank transfer|card txn|card transaction|transaction id|txn id|utr|rrn|refund|reversal|cashback|salary credited|payment of|paid using/.test(lower);
  const hasMoneySignal = /₹|\binr\b|\brs\.?\s*\d|amount|a\/c|account|card|upi|vpa|utr|rrn/.test(lower);
  const promotionalOnly = /offer|sale|discount|coupon|newsletter|statement ready|reward points|pre-approved|loan offer|insurance offer/.test(lower) && !hasTransactionAction;
  return hasTransactionAction && hasMoneySignal && !promotionalOnly;
}

function inferMerchant(text: string, subject: string) {
  const clean = text.replace(/\s+/g, ' ');
  const patterns = [
    /(?:merchant|at|to|towards)\s*[:.-]?\s*([A-Z][A-Za-z0-9&@ ._/-]{2,45}?)(?:\s+on|\s+using|\s+via|\s+ref|\.|,|$)/,
    /(?:VPA|UPI ID)\s*[:.-]?\s*([A-Za-z0-9._@-]{3,60})/i,
  ];
  for (const pattern of patterns) {
    const match = clean.match(pattern);
    if (match) return match[1].trim();
  }
  return subject
    .replace(/transaction|payment|debit|credit|alert|notification|successful/gi, '')
    .replace(/[-:|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50) || 'Bank transaction';
}

function transactionReference(text: string) {
  const patterns = [
    /(?:UTR|RRN|reference(?:\s*(?:no|number|id))?|ref(?:\s*(?:no|number|id))?|transaction\s*id|txn\s*id)\s*[:#.-]?\s*([A-Z0-9_-]{6,40})/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[1].toUpperCase();
  }
  return null;
}

function categoryNameFor(merchant: string, text: string, type: string) {
  const haystack = `${merchant} ${text}`.toLowerCase();
  if (type === 'INCOME' && /salary/.test(haystack)) return 'Salary';
  if (/swiggy|zomato|restaurant|cafe|food|dining|blinkit|zepto|instamart/.test(haystack)) return 'Food';
  if (/uber|ola|rapido|flight|airlines|irctc|train|metro|fuel|petrol/.test(haystack)) return 'Travel';
  if (/amazon|flipkart|myntra|ajio|shopping|store/.test(haystack)) return 'Shopping';
  if (/electricity|mobile|broadband|recharge|bill|insurance|credit card/.test(haystack)) return 'Bills';
  if (/sip|mutual fund|stock|investment|zerodha|groww/.test(haystack)) return 'Investment';
  return 'Other';
}

function providerFromSender(sender: string) {
  const lower = sender.toLowerCase();
  if (lower.includes('hdfc')) return 'HDFC';
  if (lower.includes('axis')) return 'Axis';
  if (lower.includes('canara')) return 'Canara';
  if (lower.includes('icici')) return 'ICICI';
  if (lower.includes('sbi') || lower.includes('state bank')) return 'SBI';
  if (lower.includes('kotak')) return 'Kotak';
  if (lower.includes('idfc')) return 'IDFC';
  if (lower.includes('indusind')) return 'IndusInd';
  if (lower.includes('yesbank') || lower.includes('yes bank')) return 'YES Bank';
  if (lower.includes('americanexpress') || lower.includes('american express') || lower.includes('amex')) return 'Amex';
  if (lower.includes('diners')) return 'Diners Club';
  return sender.match(/@([^.>]+)/)?.[1]?.toUpperCase() || 'Bank';
}

async function accountForSender(env: Env, userId: string, sender: string) {
  const provider = providerFromSender(sender);
  const existing = await env.DB.prepare(
    'SELECT id FROM accounts WHERE user_id = ? AND provider = ? LIMIT 1',
  ).bind(userId, provider).first<Row>();
  if (existing) return existing.id as string;

  const id = crypto.randomUUID();
  await env.DB.prepare(`
    INSERT INTO accounts (id, user_id, name, type, provider, active)
    VALUES (?, ?, ?, 'email_import', ?, 1)
  `).bind(id, userId, `${provider} alerts`, provider).run();
  return id;
}

async function sha256(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function dedupeKeyFor(sender: string, text: string, amount: number, type: string, merchant: string, occurredAt: string) {
  const provider = providerFromSender(sender);
  const ref = transactionReference(text);
  if (ref) return `ref:${provider}:${ref}`;

  const merchantKey = merchant.toLowerCase().replace(/[^a-z0-9@]+/g, '').slice(0, 40);
  const minute = occurredAt.slice(0, 16);
  return `fp:${await sha256(`${provider}|${type}|${amount.toFixed(2)}|${merchantKey}|${minute}`)}`;
}

async function listCandidateMessageIds(token: string) {
  // Only ask Gmail for messages that look like bank/card transaction alerts.
  // Two brace groups next to each other are ANDed: sender must look financial
  // and content must contain transaction language.
  const bankSenders = '{from:hdfcbank from:axisbank from:axis.bank.in from:canarabank from:icicibank from:sbi from:kotak from:idfc from:indusind from:yesbank from:bankofbaroda from:pnb from:unionbank from:federalbank from:rblbank from:aubank from:americanexpress from:dinersclub from:citi from:hsbc from:sc.com from:dbs from:bankofmaharashtra from:sbmbank from:bank.in}';
  const transactionTerms = '{debited credited debit credit spent withdrawn withdrawal purchase UPI IMPS NEFT RTGS POS "card transaction" "card txn" refund reversal cashback UTR RRN}';
  const query = `newer_than:365d ${bankSenders} ${transactionTerms}`;
  const ids: string[] = [];
  let pageToken = '';

  for (let page = 0; page < 3 && ids.length < 300; page++) {
    const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
    url.searchParams.set('maxResults', '100');
    url.searchParams.set('q', query);
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const response = await fetch(url.toString(), { headers: { authorization: `Bearer ${token}` } });
    const body: any = await response.json();
    if (!response.ok) throw new Error(body.error?.message || 'Unable to read Gmail');

    for (const message of body.messages || []) {
      if (message?.id && !ids.includes(message.id)) ids.push(message.id);
    }
    pageToken = body.nextPageToken || '';
    if (!pageToken) break;
  }
  return ids.slice(0, 300);
}

async function markUnparsed(env: Env, userId: string, messageId: string, sender: string, subject: string) {
  await env.DB.prepare(`
    INSERT INTO imported_messages (id, user_id, provider, provider_message_id, sender, subject, confidence)
    VALUES (?, ?, 'gmail', ?, ?, ?, 'low')
    ON CONFLICT(user_id, provider, provider_message_id)
    DO UPDATE SET sender = excluded.sender, subject = excluded.subject, confidence = 'low'
  `).bind(crypto.randomUUID(), userId, messageId, sender, subject).run();
}

/**
 * Remembers a candidate email that is not a bank transaction so later syncs skip it without fetching it again.
 * Only the message id is kept: the sender and subject of non-bank mail (newsletters, receipts) are not stored.
 */
async function markIgnored(env: Env, userId: string, messageId: string) {
  await env.DB.prepare(`
    INSERT INTO imported_messages (id, user_id, provider, provider_message_id, sender, subject, confidence)
    VALUES (?, ?, 'gmail', ?, NULL, NULL, 'ignored')
    ON CONFLICT(user_id, provider, provider_message_id) DO NOTHING
  `).bind(crypto.randomUUID(), userId, messageId).run();
}

async function markDuplicate(env: Env, userId: string, messageId: string, sender: string, subject: string) {
  await env.DB.prepare(`
    INSERT INTO imported_messages (id, user_id, provider, provider_message_id, sender, subject, confidence)
    VALUES (?, ?, 'gmail', ?, ?, ?, 'duplicate')
    ON CONFLICT(user_id, provider, provider_message_id)
    DO UPDATE SET sender = excluded.sender, subject = excluded.subject, confidence = 'duplicate'
  `).bind(crypto.randomUUID(), userId, messageId, sender, subject).run();
}

export async function syncGmailV2(env: Env, user: AuthUser, accessToken?: string) {
  const token = accessToken || await getFreshAccessToken(env, user.id);
  const messageIds = await listCandidateMessageIds(token);

  let imported = 0;
  let duplicates = 0;
  let unparsed = 0;
  let alreadyImported = 0;
  let ignoredNonBank = 0;
  let gmailFetches = 0;
  let more = false;

  // Keep comfortably below Cloudflare's per-invocation subrequest ceiling.
  const MAX_MESSAGE_FETCHES = 25;

  for (const messageId of messageIds) {
    const existingMessage = await env.DB.prepare(`
      SELECT id, transaction_id, confidence
      FROM imported_messages
      WHERE user_id = ? AND provider = 'gmail' AND provider_message_id = ?
    `).bind(user.id, messageId).first<Row>();

    if (existingMessage?.transaction_id) {
      alreadyImported++;
      continue;
    }
    if (existingMessage?.confidence === 'duplicate') {
      duplicates++;
      continue;
    }
    // Already checked and skipped (not a bank transaction, or no amount found): don't spend the fetch budget again,
    // otherwise the same skipped emails use up every sync and older bank alerts are never reached.
    if (existingMessage?.confidence === 'ignored') {
      ignoredNonBank++;
      continue;
    }
    if (existingMessage?.confidence === 'low') {
      unparsed++;
      continue;
    }
    if (gmailFetches >= MAX_MESSAGE_FETCHES) { more = true; break; }

    gmailFetches++;
    const response = await fetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${messageId}?format=full`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const message: any = await response.json();
    if (!response.ok) {
      unparsed++;
      continue;
    }

    const subject = header(message.payload, 'Subject');
    const sender = header(message.payload, 'From');
    const body = gmailBody(message.payload);
    const combined = `${subject}\n${message.snippet || ''}\n${body}`;

    // Final guard: even if Gmail search matched loosely, never import merchant
    // receipts, newsletters or other non-bank email.
    if (!isBankSender(sender) || !isBankTransactionContent(combined)) {
      await markIgnored(env, user.id, messageId);
      ignoredNonBank++;
      continue;
    }

    const amount = extractAmount(combined);
    const type = inferType(combined);

    if (!amount || !type) {
      await markUnparsed(env, user.id, messageId, sender, subject);
      unparsed++;
      continue;
    }

    const merchant = inferMerchant(combined, subject);
    const occurredAt = message.internalDate
      ? new Date(Number(message.internalDate)).toISOString()
      : new Date().toISOString();
    const dedupeKey = await dedupeKeyFor(sender, combined, amount, type, merchant, occurredAt);

    const duplicate = await env.DB.prepare(`
      SELECT transaction_id FROM imported_messages
      WHERE user_id = ? AND dedupe_key = ? AND transaction_id IS NOT NULL
      LIMIT 1
    `).bind(user.id, dedupeKey).first<Row>();
    if (duplicate?.transaction_id) {
      await markDuplicate(env, user.id, messageId, sender, subject);
      duplicates++;
      continue;
    }

    // The raw merchant text is kept (and still drives the dedupe key and keyword categories above, so
    // fingerprints stay stable); the normalized name is displayed and its key matches the user's merchant rules.
    const normalized = normalizeMerchant(merchant);
    const rule = await findRule(env.DB, user.id, normalized.key, type);
    const categoryName = categoryNameFor(merchant, combined, type);
    const category = rule
      ? { id: rule.categoryId }
      : await env.DB.prepare(
        'SELECT id FROM categories WHERE user_id = ? AND name = ? AND archived = 0 LIMIT 1',
      ).bind(user.id, categoryName).first<Row>();
    const confidence = rule || categoryName !== 'Other' ? 'high' : 'medium';
    const accountId = await accountForSender(env, user.id, sender);
    const txId = crypto.randomUUID();
    const now = new Date().toISOString();

    const transactionInsert = env.DB.prepare(`
      INSERT INTO transactions (
        id, user_id, amount, currency, type, review_status, description,
        merchant, merchant_raw, merchant_key, occurred_at, category_id, subcategory_id, category_source,
        account_id, note, created_at, updated_at
      ) VALUES (?, ?, ?, 'INR', ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      txId, user.id, amount, type, subject || merchant, normalized.name || merchant, merchant, normalized.key, occurredAt,
      category?.id || null, rule?.subcategoryId || null, rule ? 'rule' : null,
      accountId, 'Imported from bank email', now, now,
    );

    const importedMessageWrite = existingMessage
      ? env.DB.prepare(`
          UPDATE imported_messages
          SET sender = ?, subject = ?, confidence = ?, transaction_id = ?, dedupe_key = ?
          WHERE id = ?
        `).bind(
          sender, subject, confidence, txId, dedupeKey, existingMessage.id,
        )
      : env.DB.prepare(`
          INSERT INTO imported_messages (
            id, user_id, provider, provider_message_id, sender, subject,
            confidence, transaction_id, dedupe_key
          ) VALUES (?, ?, 'gmail', ?, ?, ?, ?, ?, ?)
        `).bind(
          crypto.randomUUID(), user.id, messageId, sender, subject,
          confidence, txId, dedupeKey,
        );

    try {
      await env.DB.batch([transactionInsert, importedMessageWrite]);
      imported++;
    } catch (error) {
      const raced = await env.DB.prepare(`
        SELECT transaction_id FROM imported_messages
        WHERE user_id = ? AND dedupe_key = ? AND transaction_id IS NOT NULL
        LIMIT 1
      `).bind(user.id, dedupeKey).first<Row>();
      if (raced?.transaction_id) {
        await markDuplicate(env, user.id, messageId, sender, subject);
        duplicates++;
        continue;
      }
      throw error;
    }
  }

  await env.DB.prepare('UPDATE user_auth SET last_sync_at = ? WHERE user_id = ?')
    .bind(new Date().toISOString(), user.id).run();

  return {
    imported,
    duplicates,
    unparsed,
    alreadyImported,
    ignoredNonBank,
    checked: gmailFetches,
    more,
    candidateMessages: messageIds.length,
  };
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8' },
});

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'POST' && url.pathname === '/gmail/sync') {
      try {
        const user = await currentUser(request, env);
        if (!user) return json({ error: 'Authentication required' }, 401);
        return json(await syncGmailV2(env, user));
      } catch (error) {
        console.error('Gmail sync failed', error);
        return json({ error: error instanceof Error ? error.message : 'Gmail sync failed' }, 500);
      }
    }

    return app.fetch(request, env);
  },
};
