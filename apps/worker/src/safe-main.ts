import app from './main';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
}

type Row = Record<string, any>;
type AuthUser = { id: string; name: string; email: string; picture?: string | null };

const MAX_MESSAGE_FETCHES = 30;
const MAX_RETRIES_PER_RUN = 5;
const GMAIL_QUERY = 'newer_than:365d {transaction debited credited debit credit spent paid payment purchase UPI POS card INR "Rs."}';

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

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

async function decryptRefreshToken(env: Env, ciphertext: string, iv: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.TOKEN_ENCRYPTION_KEY));
  const key = await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['decrypt']);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(iv) }, key, base64ToBytes(ciphertext));
  return new TextDecoder().decode(decrypted);
}

async function accessToken(env: Env, userId: string) {
  const auth = await env.DB.prepare(
    'SELECT refresh_token_ciphertext, refresh_token_iv FROM user_auth WHERE user_id = ?',
  ).bind(userId).first<Row>();
  if (!auth?.refresh_token_ciphertext || !auth?.refresh_token_iv) {
    throw new Error('Gmail is not connected. Sign in with Google again.');
  }

  const refreshToken = await decryptRefreshToken(env, auth.refresh_token_ciphertext, auth.refresh_token_iv);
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
  if (!response.ok || !body.access_token) throw new Error(body.error_description || 'Unable to refresh Google access');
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
  const parts: string[] = [];
  if (payload.body?.data) {
    const decoded = decodeBase64Url(payload.body.data);
    parts.push(payload.mimeType === 'text/html' ? stripHtml(decoded) : decoded);
  }
  for (const part of Array.isArray(payload.parts) ? payload.parts : []) parts.push(gmailBody(part));
  return parts.filter(Boolean).join('\n');
}

function header(payload: any, name: string) {
  return (payload?.headers || []).find((h: any) => String(h.name).toLowerCase() === name.toLowerCase())?.value || '';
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

function inferMerchant(text: string, subject: string) {
  const clean = text.replace(/\s+/g, ' ');
  const match = clean.match(/(?:merchant|at|to|towards)\s*[:.-]?\s*([A-Z][A-Za-z0-9&@ ._/-]{2,45}?)(?:\s+on|\s+using|\s+via|\s+ref|\.|,|$)/)
    || clean.match(/(?:VPA|UPI ID)\s*[:.-]?\s*([A-Za-z0-9._@-]{3,60})/i);
  if (match) return match[1].trim();
  return subject.replace(/transaction|payment|debit|credit|alert|notification|successful/gi, '')
    .replace(/[-:|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50) || 'Email transaction';
}

function providerFromSender(sender: string) {
  const lower = sender.toLowerCase();
  if (lower.includes('hdfc')) return 'HDFC';
  if (lower.includes('axis')) return 'Axis';
  if (lower.includes('canara')) return 'Canara';
  if (lower.includes('icici')) return 'ICICI';
  if (lower.includes('sbi')) return 'SBI';
  if (lower.includes('kotak')) return 'Kotak';
  if (lower.includes('idfc')) return 'IDFC';
  return sender.match(/@([^.>]+)/)?.[1]?.toUpperCase() || 'Email';
}

function transactionReference(text: string) {
  return text.match(/(?:UTR|RRN|reference(?:\s*(?:no|number|id))?|ref(?:\s*(?:no|number|id))?|transaction\s*id|txn\s*id)\s*[:#.-]?\s*([A-Z0-9_-]{6,40})/i)?.[1]?.toUpperCase() || null;
}

async function sha256(value: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function dedupeKey(sender: string, text: string, amount: number, type: string, merchant: string, occurredAt: string) {
  const provider = providerFromSender(sender);
  const ref = transactionReference(text);
  if (ref) return `ref:${provider}:${ref}`;
  const merchantKey = merchant.toLowerCase().replace(/[^a-z0-9@]+/g, '').slice(0, 40);
  return `fp:${await sha256(`${provider}|${type}|${amount.toFixed(2)}|${merchantKey}|${occurredAt.slice(0, 16)}`)}`;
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

async function ensureAccount(env: Env, userId: string, sender: string) {
  const provider = providerFromSender(sender);
  const existing = await env.DB.prepare('SELECT id FROM accounts WHERE user_id = ? AND provider = ? LIMIT 1').bind(userId, provider).first<Row>();
  if (existing?.id) return existing.id as string;
  const id = crypto.randomUUID();
  await env.DB.prepare(`INSERT INTO accounts (id, user_id, name, type, provider, active) VALUES (?, ?, ?, 'email_import', ?, 1)`)
    .bind(id, userId, `${provider} alerts`, provider).run();
  return id;
}

async function listIds(token: string) {
  const url = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
  url.searchParams.set('maxResults', '200');
  url.searchParams.set('q', GMAIL_QUERY);
  const response = await fetch(url.toString(), { headers: { authorization: `Bearer ${token}` } });
  const body: any = await response.json();
  if (!response.ok) throw new Error(body.error?.message || 'Unable to read Gmail');
  return (body.messages || []).map((m: any) => m.id).filter(Boolean) as string[];
}

async function markMessage(env: Env, userId: string, messageId: string, sender: string, subject: string, confidence: string) {
  await env.DB.prepare(`
    INSERT INTO imported_messages (id, user_id, provider, provider_message_id, sender, subject, confidence)
    VALUES (?, ?, 'gmail', ?, ?, ?, ?)
    ON CONFLICT(user_id, provider, provider_message_id)
    DO UPDATE SET sender = excluded.sender, subject = excluded.subject, confidence = excluded.confidence
  `).bind(crypto.randomUUID(), userId, messageId, sender, subject, confidence).run();
}

async function safeSync(request: Request, env: Env) {
  const user = await currentUser(request, env);
  if (!user) return json({ error: 'Authentication required' }, 401);

  const token = await accessToken(env, user.id);
  const ids = await listIds(token);

  const unseen: Array<{ id: string; existing?: Row }> = [];
  const retryable: Array<{ id: string; existing: Row }> = [];
  let alreadyImported = 0;
  let duplicates = 0;

  for (const id of ids) {
    const existing = await env.DB.prepare(`
      SELECT id, transaction_id, confidence
      FROM imported_messages
      WHERE user_id = ? AND provider = 'gmail' AND provider_message_id = ?
    `).bind(user.id, id).first<Row>();
    if (!existing) unseen.push({ id });
    else if (existing.transaction_id) alreadyImported++;
    else if (existing.confidence === 'duplicate') duplicates++;
    else retryable.push({ id, existing });
  }

  const selected = [
    ...unseen.slice(0, MAX_MESSAGE_FETCHES),
    ...retryable.slice(0, Math.max(0, Math.min(MAX_RETRIES_PER_RUN, MAX_MESSAGE_FETCHES - unseen.length))),
  ].slice(0, MAX_MESSAGE_FETCHES);

  let imported = 0;
  let unparsed = 0;

  for (const candidate of selected) {
    const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${candidate.id}?format=full`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const message: any = await response.json();
    if (!response.ok) { unparsed++; continue; }

    const subject = header(message.payload, 'Subject');
    const sender = header(message.payload, 'From');
    const combined = `${subject}\n${message.snippet || ''}\n${gmailBody(message.payload)}`;
    const amount = extractAmount(combined);
    const type = inferType(combined);
    if (!amount || !type) {
      await markMessage(env, user.id, candidate.id, sender, subject, 'low');
      unparsed++;
      continue;
    }

    const merchant = inferMerchant(combined, subject);
    const occurredAt = message.internalDate ? new Date(Number(message.internalDate)).toISOString() : new Date().toISOString();
    const key = await dedupeKey(sender, combined, amount, type, merchant, occurredAt);
    const duplicate = await env.DB.prepare(`
      SELECT transaction_id FROM imported_messages
      WHERE user_id = ? AND dedupe_key = ? AND transaction_id IS NOT NULL
      LIMIT 1
    `).bind(user.id, key).first<Row>();
    if (duplicate?.transaction_id) {
      await markMessage(env, user.id, candidate.id, sender, subject, 'duplicate');
      duplicates++;
      continue;
    }

    const categoryName = categoryNameFor(merchant, combined, type);
    const category = await env.DB.prepare('SELECT id FROM categories WHERE user_id = ? AND name = ? LIMIT 1')
      .bind(user.id, categoryName).first<Row>();
    const accountId = await ensureAccount(env, user.id, sender);
    const txId = crypto.randomUUID();
    const now = new Date().toISOString();

    const txInsert = env.DB.prepare(`
      INSERT INTO transactions (id, user_id, amount, currency, type, review_status, description, merchant, occurred_at, category_id, account_id, note, created_at, updated_at)
      VALUES (?, ?, ?, 'INR', ?, 'PENDING', ?, ?, ?, ?, ?, 'Imported from Gmail', ?, ?)
    `).bind(txId, user.id, amount, type, subject || merchant, merchant, occurredAt, category?.id || null, accountId, now, now);

    const msgWrite = candidate.existing
      ? env.DB.prepare(`
          UPDATE imported_messages
          SET sender = ?, subject = ?, confidence = ?, transaction_id = ?, dedupe_key = ?
          WHERE id = ?
        `).bind(sender, subject, categoryName === 'Other' ? 'medium' : 'high', txId, key, candidate.existing.id)
      : env.DB.prepare(`
          INSERT INTO imported_messages (id, user_id, provider, provider_message_id, sender, subject, confidence, transaction_id, dedupe_key)
          VALUES (?, ?, 'gmail', ?, ?, ?, ?, ?, ?)
        `).bind(crypto.randomUUID(), user.id, candidate.id, sender, subject, categoryName === 'Other' ? 'medium' : 'high', txId, key);

    try {
      await env.DB.batch([txInsert, msgWrite]);
      imported++;
    } catch (error) {
      const raced = await env.DB.prepare(`SELECT transaction_id FROM imported_messages WHERE user_id = ? AND dedupe_key = ? AND transaction_id IS NOT NULL LIMIT 1`)
        .bind(user.id, key).first<Row>();
      if (raced?.transaction_id) {
        await markMessage(env, user.id, candidate.id, sender, subject, 'duplicate');
        duplicates++;
      } else {
        throw error;
      }
    }
  }

  await env.DB.prepare('UPDATE user_auth SET last_sync_at = ? WHERE user_id = ?').bind(new Date().toISOString(), user.id).run();

  const remaining = Math.max(0, unseen.length + retryable.length - selected.length);
  return json({
    imported,
    duplicates,
    unparsed,
    alreadyImported,
    checked: ids.length,
    processed: selected.length,
    remaining,
    batchLimited: remaining > 0,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/gmail/sync') {
      try {
        return await safeSync(request, env);
      } catch (error) {
        console.error('Safe Gmail sync failed', error);
        return json({ error: error instanceof Error ? error.message : 'Unable to sync Gmail' }, 500);
      }
    }
    return app.fetch(request, env);
  },
};
