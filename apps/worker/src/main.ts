import app from './index';
import { normalizeMerchant } from './merchant';
import { findRule, loadRuleMatcher } from './merchant-rules';
import { categoryForMerchant, type CategoryChoice } from './categorize';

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
    signal: AbortSignal.timeout(15000),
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

// How sure the wording is that money actually moved. Banks send offers from the same address as real alerts, and
// offers borrow alert words ("get it credited to your account", "every ₹100 spent"), so stronger wording wins.
// Definite: "has been debited", "is credited", "Thank you for using your card for Rs 1099 at", "A/c XX12 debited".
const DEFINITE_TRANSACTION = /\b(?:has|have)\s+been\s+(?:debited|credited|spent|withdrawn|charged|deducted|transferred|received|paid)\b|\b(?:is|was|were|got)\s+(?:debited|credited|withdrawn|charged|deducted)\b|\byou\s+(?:have\s+)?(?:done|made)\s+(?:a|an)\s+(?:upi|card|net\s*banking|imps|neft|rtgs)\b|\bthank\s+you\s+for\s+using\s+your\b[^.]{0,80}?\b(?:for|of)\s+(?:₹|inr|rs\.?)\s*\d|\ba\/c\s+(?:no\.?\s*)?[x*\d]+\s+(?:is\s+|has\s+been\s+)?(?:debited|credited)\b|\b(?:used|utili[sz]ed)\s+for\s+(?:a|an|the)?\s*(?:transaction|purchase|payment)\b/i;
// Likely: an amount followed by a past-tense movement ("INR 500.00 debited A/c no. XX1234"), or "Transaction Amount: INR 899".
const LIKELY_TRANSACTION = /(?:₹|\binr|\brs\.?)\s*[\d,]+(?:\.\d+)?\s+(?:has\s+been\s+|is\s+|was\s+)?(?:debited|credited|withdrawn)\b|\b(?:transaction|txn)\s+amount\s*[:=-]\s*(?:₹|inr|rs\.?)\s*\d/i;
// Possible: also appears in adverts, so it only counts when nothing looks promotional.
const POSSIBLE_TRANSACTION = /\bspent\s+(?:on|at|using|via|from)\b|\bwithdrawn\s+(?:from|at)\b|\bpaid\s+(?:to|at|from|via|using)\b|\bdebited\s+(?:from|to|for|with|by|via|at|towards)\b|\bcredited\s+(?:to|in|into|from|with|by)\b|\b(?:payment|transfer)\s+(?:of\s+)?(?:₹|inr|rs\.?)\s*[\d,]+(?:\.\d+)?\s+(?:to|from|towards)\b/i;
// Never transactions, whatever else the email says.
// EMI conversions restructure a purchase that was already counted; importing them would count it twice.
const EMI_CONVERSION = /smart\s*-?\s*emi|\bemi\s+(?:conversion|booking|booked|is\s+now\s+active)|convert(?:ed)?\s+(?:it\s+|this\s+|your\s+)?(?:\w+\s+){0,3}(?:in)?to\s+(?:an?\s+)?emis?\b|\bflexipay\b|dial[\s-]?an[\s-]?emi|\b(?:jumbo|insta)\s+loan\b/i;
const NEVER_TRANSACTION = new RegExp(String.raw`\bOTP\b|one[\s-]time\s+password|verification\s+code|` + EMI_CONVERSION.source, 'i');
// Subjects of offers, statements and reminders.
const PROMO_SUBJECT = /smart\s*-?\s*emi|\bemi\b.*\b(?:offer|convert|conversion)\b|\bconvert\b|pre-?approved|\boffers?\b|\bexclusive\b|\beligible\b|\bupgrade\b|\blimit\s+(?:increase|enhancement)|\bloan\b|insurance|\bstatement\b|amount\s+due|payment\s+due|\bdue\s+date\b|\breminder\b|\bnewsletter\b|\binvit|\bwebinar\b|reward\s+points|\bcoupon\b|\bdiscount\b|\bsale\b|\bcashback\s+offer|\bkyc\b/i;
// The same signals inside the body.
const PROMO_BODY = /smart\s*-?\s*emi|convert\s+(?:it|this|your|the)?\s*(?:\w+\s+){0,3}(?:in)?to\s+(?:an?\s+)?emi|pre-?approved|\bapply\s+now\b|\b(?:is|are)\s+eligible\b|\bavail\s+(?:this|the|an?)\b|limit\s+(?:increase|enhancement)|\boffer\b|statement\s+(?:is\s+)?(?:ready|generated)|total\s+amount\s+due|minimum\s+amount\s+due|payment\s+due|reward\s+points|\bcoupon\b|\bnewsletter\b|\bevery\s+(?:₹|inr|rs\.?)\s*\d/i;

export function isBankTransactionContent(text: string, subject = '') {
  const all = `${subject}\n${text}`;
  if (NEVER_TRANSACTION.test(all)) return false;
  const lower = text.toLowerCase();
  if (!/₹|\binr\b|\brs\.?\s*\d|amount|a\/c|account|card|upi|vpa|utr|rrn/.test(lower)) return false;
  if (DEFINITE_TRANSACTION.test(all)) return true;
  if (subject && PROMO_SUBJECT.test(subject)) return false;
  if (LIKELY_TRANSACTION.test(all)) return true;
  if (PROMO_BODY.test(all)) return false;
  if (POSSIBLE_TRANSACTION.test(all)) return true;
  const hasTransactionAction = /debited|credited|debit of|credit of|spent|withdrawn|withdrawal|cash withdrawal|purchase|pos|upi|imps|neft|rtgs|fund transfer|bank transfer|card txn|card transaction|transaction id|txn id|utr|rrn|refund|reversal|cashback|salary credited|payment of|paid using/.test(lower);
  const promotionalOnly = /offer|sale|discount|coupon|newsletter|statement ready|reward points|pre-approved|loan offer|insurance offer/.test(lower);
  return hasTransactionAction && !promotionalOnly;
}

// Words that show a captured phrase is the customer's own account, card or bank rather than the merchant.
const NOT_A_MERCHANT = /^(?:your|you|the|a|an|my|our|this|that|it|xx|ending|rs|inr|a\/c|ac|acct|account|card|bank|debit|credit|mobile|net|internet|beneficiary|customer|cust|vpa|upi|atm|linked|with|of|for|on|in|by|from|to)\b|\bbank\b|\b(?:prepaid|credit|debit|forex)\s+card\b|\b(?:a\/c|account|acct|card\s+(?:no|number|ending)|ending\s+(?:with|in)|xx\d|\*\*\d|bank\s+(?:card|account|a\/c)|customer\s+care|net\s*banking|mobile\s+banking)\b/i;
const MERCHANT_END = String.raw`(?=\s+(?:on|using|via|ref|reference|for|with|from|avl|available|bal|balance|dated|date|time|card|info|txn|transaction|upi|thru|through|by|is|was|has|in|at)\b|\s*[.,;()|:]|\s{2,}|$)`;

function merchantCandidate(value: string | undefined) {
  const candidate = String(value || '').replace(/\s+/g, ' ').replace(/^[\s:.-]+|[\s:.-]+$/g, '').trim();
  if (candidate.length < 2 || !/\p{L}{2}/u.test(candidate) || /^\d/.test(candidate) || NOT_A_MERCHANT.test(candidate)) return '';
  if (candidate.includes('@') && !readableVpa(candidate)) return '';
  // Sentence fragments from the alert's own wording ("help you quickly check a recent", "manage your e-Mandates").
  if (ALERT_WORDING.test(candidate)) return '';
  return candidate;
}

/**
 * The merchant or person a bank alert names, as written by the bank. Falls back to a plain label for the kind of
 * transaction, never to the subject line (subjects like "Rs. 1099 debited" or "HDFC Bank Prepaid Card" are not names).
 */
// Formats seen in real alerts (HDFC, Axis, Canara, Bank of Maharashtra). Each captures the payee as the bank wrote it.
const DATE_AFTER = String.raw`(?=\s+on\s+\d|\s+on\s+[A-Z][a-z]{2}\b|\s+Date\b|\s+dated\b|\s+with\s+(?:UMRN|UPI)|\s*\/|\s*\(|\s*\.\s|\s*,|$)`;
const KNOWN_FORMATS: RegExp[] = [
  // "towards VPA x@axl (AMAR PRATAP GOND) on" / "to VPA swiggy@ybl SWIGGY LIMITED on"
  /\b(?:towards|to|from|by)\s+VPA\s+[A-Za-z0-9._*-]+@[A-Za-z][A-Za-z0-9.]*\s*\(([^)]{2,60})\)/i,
  // Money received: "Sender: DIVYA SONAWANE (VPA: …)" / "Remitter: …"
  /\b(?:sender|remitter)(?:\s+name)?\s*[:-]\s*([A-Za-z][A-Za-z .&'-]{1,60}?)\s*(?:\(|\bc\.|\bVPA\b|\bUPI\b|$)/i,
  // Axis: "Merchant Name: RELIANCE RE Axis Bank Credit Card No." / refunds: "From Merchant: SWIGGY PVT LTD FOOD1 Date"
  /\b(?:from\s+)?merchant(?:\s+name)?\s*[:-]\s*([A-Za-z0-9][A-Za-z0-9&@.'*\/ _-]{1,60}?)(?=\s+(?:Axis|HDFC|ICICI|SBI|Kotak)\b|\s+(?:Card|Date|Time|Transaction|Amount)\b|\s{2,}|$)/i,
  // HDFC debit card: "…Debit Card ending 1234 at PZ HDFC CC BILLPAY on 17 Dec" (card or ATM)
  new RegExp(String.raw`\bcard\s+(?:ending|no\.?)\s*[x*]*\d+\s+at\s+(.{2,60}?)` + DATE_AFTER, 'i'),
  // HDFC credit card / mandate: "towards OPENAI *CHATGPT SUBSCR on 15 Dec" / "towards MF Utilities India Pvt Ltd/1676… with UMRN"
  new RegExp(String.raw`\btowards\s+(?!VPA\b)(.{2,60}?)` + DATE_AFTER, 'i'),
  // Canara credit: "CREDITED on 30/11/26 to your account XX from NAMRATA NARE with UPI Ref"
  /\bfrom\s+([A-Z][A-Z .&'-]{1,60}?)\s+with\s+UPI\b/,
];

/**
 * A UPI ID worth showing: not masked by the bank ("***********mart@axb") and with a real word in it, so
 * "blinkit.payu@hdfcbank" counts but "q557461764@ybl" or "2902@yesbank" do not (those become "UPI payment").
 */
function readableVpa(vpa: string) {
  if (vpa.includes('*') || /^(?:paytmqr|bharatpe|q\d|upiqr|qr)/i.test(vpa)) return false;
  const name = normalizeMerchant(vpa).name;
  return Boolean(name) && /[A-Za-z]{3,}/.test(name) && /[aeiou]/i.test(name) && !/\d/.test(vpa.split('@')[0].replace(/[._-]/g, '').slice(0, 1));
}

const ALERT_WORDING = /\b(?:you|your|report|transaction|txn|alert|check|details|inform|manage|mandates?|reportfraud|fraud|block|reissue|call|sms|click|visit|login|log\s+in|dear|customer)\b/i;
// Labels the parser makes up when the bank names no payee; shown as they are, never run through normalizeMerchant.
export const MERCHANT_LABELS = new Set(['UPI payment', 'Card payment', 'Bank transfer', 'Bank transaction', 'ATM withdrawal', 'Money received', 'Refund', 'Salary', 'Dividend', 'Prepaid card top-up', 'Credit card bill payment']);
const displayName = (raw: string) => MERCHANT_LABELS.has(raw) ? raw : (normalizeMerchant(raw).name || raw);

/** A bank's own products: paying a card bill or topping up a prepaid card moves money, it isn't spending. */
export function isOwnCardPayment(merchant: string) {
  return /\bcc\s*bill\s*pay|credit\s*card\s*bill|card\s*bill\s*payment|\bcc\s+payment\b/i.test(merchant);
}

export function inferMerchant(text: string, subject = '', type: string | null = null) {
  // The subject ("UPI/IMPS/MB Transaction Alert", "❗ You have done a UPI txn") is never the payee.
  const body = subject && text.startsWith(subject) ? text.slice(subject.length) : text;
  const clean = body.replace(/\s+/g, ' ');
  const lowerText = clean.toLowerCase();
  if (/\batm\s+withdrawal|\bcash\s+withdrawal|\bwithdrawn\b[^.]{0,40}\batm\b/.test(lowerText)) return 'ATM withdrawal';
  for (const format of KNOWN_FORMATS) {
    const found = clean.match(format)?.[1]?.trim();
    if (!found) continue;
    if (/prepaid\s+card/i.test(found)) return 'Prepaid card top-up';
    if (isOwnCardPayment(found)) return 'Credit card bill payment';
    // PayZapp payments arrive as "PZ ELECTRICITY", "PZRECHARGE NON BBPS".
    const candidate = found.replace(/\s*[*]+\s*/g, ' ').replace(/^PZ\s*(?=[A-Z]{3})/, '').replace(/\s+/g, ' ').trim();
    if (candidate && !NOT_A_MERCHANT.test(candidate.replace(/^the\s+/i, '')) && !ALERT_WORDING.test(candidate) && /\p{L}{2}/u.test(candidate)) return candidate;
  }
  // HDFC RuPay UPI: "Paid to blinkit.payu@hdfcbank Date:" — the UPI ID is all the bank gives.
  const paidTo = clean.match(/\bpaid\s+to\s+([A-Za-z0-9._*-]+@[A-Za-z][A-Za-z0-9.]*)/i);
  if (paidTo) return readableVpa(paidTo[1]) ? paidTo[1] : 'UPI payment';
  if (/\bdividend\b/.test(lowerText) && type === 'INCOME') return 'Dividend';
  // "to VPA swiggy@ybl SWIGGY on 16-12-26" / "from VPA ravi@okaxis RAVI KUMAR on": the bank's name for the payee.
  const vpaNamed = clean.match(new RegExp(String.raw`\b(?:to|from|by)\s+VPA\s+([A-Za-z0-9._-]+@[A-Za-z][A-Za-z0-9.]*)\s+([A-Za-z][A-Za-z0-9&.' -]{1,45}?)` + MERCHANT_END, 'i'));
  if (vpaNamed) { const named = merchantCandidate(vpaNamed[2]); if (named) return named; if (readableVpa(vpaNamed[1])) return vpaNamed[1]; }
  const labelled = clean.match(new RegExp(String.raw`\b(?:merchant(?:\s+name)?|payee(?:\s+name)?|beneficiary(?:\s+name)?|remitter(?:\s+name)?|sender(?:\s+name)?)\s*[:=-]\s*([A-Za-z0-9][A-Za-z0-9&@.' /_-]{1,45}?)` + MERCHANT_END, 'i'));
  const fromLabel = merchantCandidate(labelled?.[1]);
  if (fromLabel) return fromLabel;
  // Segmented narrations like UPI/P2M/412345678901/ZOMATO or UPI-ZOMATO LTD-zomato@hdfcbank; normalizeMerchant splits them.
  const narration = clean.match(/\b(?:UPI|IMPS|NEFT|RTGS|POS|ACH|NACH)[\/-][A-Za-z0-9@&.'\/_-]{3,90}?[\/-][A-Za-z][A-Za-z0-9@&._-]*(?: [A-Z0-9&.]+\b)*/);
  if (narration && normalizeMerchant(narration[0]).name) return narration[0].trim();
  for (const match of clean.matchAll(new RegExp(String.raw`\b(?:at|to|towards|paid\s+to|sent\s+to|transferred\s+to|from|by)(?:\s*[:.-]\s*|\s+)([A-Za-z0-9][A-Za-z0-9&@.' /_*-]{1,45}?)` + MERCHANT_END, 'gi'))) {
    const candidate = merchantCandidate(match[1]);
    if (candidate) return candidate;
  }
  const vpa = clean.match(/\b(?:VPA|UPI\s*ID)\s*[:.-]?\s*([A-Za-z0-9._-]+@[A-Za-z][A-Za-z0-9.]*)/i);
  if (vpa && readableVpa(vpa[1])) return vpa[1];
  const lower = clean.toLowerCase();
  if (/\batm\b|cash\s+withdrawal/.test(lower)) return 'ATM withdrawal';
  if (type === 'INCOME') return /salary/.test(lower) ? 'Salary' : /refund|reversal/.test(lower) ? 'Refund' : 'Money received';
  if (/\bupi\b|\bvpa\b/.test(lower)) return 'UPI payment';
  if (/\b(?:neft|imps|rtgs)\b|fund\s+transfer/.test(lower)) return 'Bank transfer';
  if (/\bcard\b/.test(lower)) return 'Card payment';
  return 'Bank transaction';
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

    const response = await fetch(url.toString(), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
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

/**
 * Re-picks categories for Review items the user hasn't categorized (category_source NULL): a learned merchant rule
 * first, then the merchant name. Fixes items the older text-based guess put in the wrong category. Two queries plus
 * one batched update, however many items are waiting.
 */
async function recategorizePending(env: Env, userId: string, categories: CategoryChoice[]) {
  const pending = (await env.DB.prepare(`
    SELECT id, type, merchant, merchant_raw, merchant_key, category_id, subcategory_id FROM transactions
    WHERE user_id = ? AND review_status = 'PENDING' AND category_source IS NULL AND type IN ('EXPENSE', 'INCOME')
  `).bind(userId).all<Row>()).results;
  if (!pending.length) return 0;
  const ruleFor = await loadRuleMatcher(env.DB, userId);
  const other = categories.find(c => c.name.trim().toLowerCase() === 'other' && (c.kind || 'expense') === 'expense') || null;
  const changes: { id: string; category: string | null; subcategory: string | null; source: string | null }[] = [];
  for (const row of pending) {
    const key = row.merchant_key || normalizeMerchant(row.merchant || row.merchant_raw).key;
    const rule = ruleFor(key, row.type);
    const guess = rule ? null : categoryForMerchant(categories, row.merchant, row.merchant_raw, row.type);
    const category = rule?.categoryId ?? guess?.id ?? (row.type === 'EXPENSE' ? other?.id ?? null : null);
    const subcategory = rule?.subcategoryId ?? null;
    if (category === (row.category_id ?? null) && !rule) continue;
    if (rule && category === row.category_id && subcategory === (row.subcategory_id ?? null)) continue;
    changes.push({ id: row.id, category, subcategory: rule ? subcategory : null, source: rule ? 'rule' : null });
  }
  if (!changes.length) return 0;
  await env.DB.prepare(`
    UPDATE transactions SET
      category_id = (SELECT j.value ->> '$.category' FROM json_each(?2) j WHERE j.value ->> '$.id' = transactions.id),
      subcategory_id = (SELECT j.value ->> '$.subcategory' FROM json_each(?2) j WHERE j.value ->> '$.id' = transactions.id),
      category_source = (SELECT j.value ->> '$.source' FROM json_each(?2) j WHERE j.value ->> '$.id' = transactions.id),
      updated_at = ?3
    WHERE user_id = ?1 AND review_status = 'PENDING' AND category_source IS NULL
      AND id IN (SELECT j.value ->> '$.id' FROM json_each(?2) j)
  `).bind(userId, JSON.stringify(changes), new Date().toISOString()).run();
  return changes.length;
}

/**
 * Removes pending Review items whose stored subject or merchant shows an EMI conversion (SmartEMI and similar), without
 * fetching the email: the subject is enough, and these are never new spending. Their emails are remembered as ignored.
 */
async function removePendingEmiConversions(env: Env, userId: string) {
  const candidates = (await env.DB.prepare(`
    SELECT im.id AS message_row_id, im.subject, t.id AS transaction_id, t.merchant, t.description, t.account_id
    FROM imported_messages im JOIN transactions t ON t.id = im.transaction_id AND t.user_id = im.user_id
    WHERE im.user_id = ? AND im.provider = 'gmail' AND t.review_status = 'PENDING'
      AND (lower(coalesce(im.subject,'') || ' ' || coalesce(t.merchant,'') || ' ' || coalesce(t.description,'')) LIKE '%emi%'
        OR lower(coalesce(im.subject,'') || ' ' || coalesce(t.description,'')) LIKE '%flexipay%'
        OR lower(coalesce(im.subject,'') || ' ' || coalesce(t.description,'')) LIKE '%loan%')
  `).bind(userId).all<Row>()).results
    .filter(row => EMI_CONVERSION.test(`${row.subject || ''}\n${row.merchant || ''}\n${row.description || ''}`));
  if (!candidates.length) return 0;
  const ids = JSON.stringify(candidates.map(row => ({ tx: row.transaction_id, msg: row.message_row_id })));
  const results = await env.DB.batch([
    env.DB.prepare(`UPDATE imported_messages SET confidence = 'ignored', transaction_id = NULL, sender = NULL, subject = NULL, parser_version = ?3
      WHERE user_id = ?1 AND id IN (SELECT j.value ->> '$.msg' FROM json_each(?2) j)`).bind(userId, ids, PARSER_VERSION),
    env.DB.prepare(`DELETE FROM transactions WHERE user_id = ?1 AND review_status = 'PENDING' AND id IN (SELECT j.value ->> '$.tx' FROM json_each(?2) j)`).bind(userId, ids),
    env.DB.prepare(`UPDATE accounts SET active = 0 WHERE user_id = ? AND type = 'email_import' AND active = 1
      AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = accounts.id OR t.transfer_account_id = accounts.id)`).bind(userId),
  ]);
  return results[1].meta?.changes ?? candidates.length;
}

async function removeReparsed(env: Env, userId: string, row: Row): Promise<'removed' | 'unchanged'> {
  const results = await env.DB.batch([
    env.DB.prepare("DELETE FROM transactions WHERE id = ? AND user_id = ? AND review_status = 'PENDING'").bind(row.transaction_id, userId),
    env.DB.prepare(`UPDATE imported_messages SET confidence = 'ignored', transaction_id = NULL, sender = NULL, subject = NULL, parser_version = ?
      WHERE id = ? AND user_id = ? AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.id = ?)`).bind(PARSER_VERSION, row.message_row_id, userId, row.transaction_id),
    env.DB.prepare(`UPDATE accounts SET active = 0 WHERE id = ? AND user_id = ? AND type = 'email_import'
      AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = accounts.id OR t.transfer_account_id = accounts.id)`).bind(row.account_id ?? null, userId),
  ]);
  return results[0].meta?.changes ? 'removed' : 'unchanged';
}

const GONE = Symbol('gone');

/**
 * Reads Gmail messages six at a time (Workers allow six open connections per request), keyed by id. A failed read is
 * left out so it is retried next sync; with markGone, a deleted message (404) maps to GONE.
 */
async function fetchMessages(token: string, ids: string[], markGone = false) {
  const result = new Map<string, any>();
  for (let i = 0; i < ids.length; i += 6) {
    await Promise.all(ids.slice(i, i + 6).map(async id => {
      try {
        const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
        if (response.ok) result.set(id, await response.json());
        else if (markGone && response.status === 404) result.set(id, GONE);
      } catch { /* retried on the next sync */ }
    }));
  }
  return result;
}

// Bump when classification or merchant extraction changes; pending items from older versions are re-read on sync.
const PARSER_VERSION = 8;

/**
 * Re-reads one imported email. Offers and other non-transactions are removed from Review (the email is remembered as
 * ignored so it is never imported again); otherwise a merchant name the user has not edited is replaced with the
 * newer parser's. Only PENDING transactions are touched.
 */
async function reparseImportedMessage(env: Env, userId: string, row: Row, message: any): Promise<'removed' | 'renamed' | 'unchanged' | 'skipped'> {
  const markDone = env.DB.prepare('UPDATE imported_messages SET parser_version = ? WHERE id = ? AND user_id = ?').bind(PARSER_VERSION, row.message_row_id, userId);
  if (!message || message === GONE) {
    // A deleted email can't be re-read; keep the item as it is. Other failures are retried on the next sync.
    if (message === GONE) await markDone.run();
    return 'skipped';
  }
  const subject = header(message.payload, 'Subject');
  const sender = header(message.payload, 'From');
  const combined = `${subject}\n${message.snippet || ''}\n${gmailBody(message.payload)}`;
  if (!isBankSender(sender) || !isBankTransactionContent(combined, subject)) return removeReparsed(env, userId, row);
  // Merchant names can't be edited in the app (only categories, notes and amounts), so the name is always the parser's.
  const raw = inferMerchant(combined, subject, row.type);
  if (raw === 'Credit card bill payment') return removeReparsed(env, userId, row);
  const normalized = normalizeMerchant(raw);
  const name = displayName(raw);
  if (!name || name === row.merchant) {
    await markDone.run();
    return 'unchanged';
  }
  await env.DB.batch([
    env.DB.prepare("UPDATE transactions SET merchant = ?, merchant_raw = ?, merchant_key = ?, updated_at = ? WHERE id = ? AND user_id = ? AND review_status = 'PENDING'")
      .bind(name, raw, normalized.key, new Date().toISOString(), row.transaction_id, userId),
    markDone,
  ]);
  return 'renamed';
}

export async function syncGmailV2(env: Env, user: AuthUser, accessToken?: string) {
  const token = accessToken || await getFreshAccessToken(env, user.id);
  const messageIds = await listCandidateMessageIds(token);
  const categories = (await env.DB.prepare('SELECT id, name, kind FROM categories WHERE user_id = ? AND archived = 0')
    .bind(user.id).all<CategoryChoice>()).results;

  let imported = 0;
  let duplicates = 0;
  let unparsed = 0;
  let alreadyImported = 0;
  let ignoredNonBank = 0;
  let gmailFetches = 0;
  let more = false;

  // Keep comfortably below Cloudflare's per-invocation subrequest ceiling.
  const MAX_MESSAGE_FETCHES = 25;
  // Pending items from an older parser are re-read in the same budget: new emails get at most 15 fetches while any
  // are waiting, so fixing old items never has to wait until every new email has been read.
  const removedEmi = await removePendingEmiConversions(env, user.id);
  const staleWaiting = await env.DB.prepare(`
    SELECT COUNT(*) AS n FROM imported_messages im JOIN transactions t ON t.id = im.transaction_id AND t.user_id = im.user_id
    WHERE im.user_id = ? AND im.provider = 'gmail' AND im.parser_version < ? AND t.review_status = 'PENDING'
  `).bind(user.id, PARSER_VERSION).first<Row>();
  const newEmailBudget = Number(staleWaiting?.n || 0) > 0 ? 15 : MAX_MESSAGE_FETCHES;

  // One query for what is already known about every candidate, instead of one per email.
  const known = new Map((await env.DB.prepare(`
    SELECT provider_message_id, id, transaction_id, confidence FROM imported_messages
    WHERE user_id = ? AND provider = 'gmail' AND provider_message_id IN (SELECT value FROM json_each(?))
  `).bind(user.id, JSON.stringify(messageIds)).all<Row>()).results.map(row => [row.provider_message_id, row]));
  const toRead: string[] = [];
  for (const messageId of messageIds) {
    const existingMessage = known.get(messageId);
    if (existingMessage?.transaction_id) { alreadyImported++; continue; }
    if (existingMessage?.confidence === 'duplicate') { duplicates++; continue; }
    // Already checked and skipped (not a bank transaction, or no amount found): don't spend the fetch budget again,
    // otherwise the same skipped emails use up every sync and older bank alerts are never reached.
    if (existingMessage?.confidence === 'ignored') { ignoredNonBank++; continue; }
    if (existingMessage?.confidence === 'low') { unparsed++; continue; }
    if (toRead.length >= newEmailBudget) { more = true; break; }
    toRead.push(messageId);
  }
  gmailFetches += toRead.length;
  const messages = await fetchMessages(token, toRead);

  for (const messageId of toRead) {
    const existingMessage = known.get(messageId);
    const message: any = messages.get(messageId);
    if (!message) {
      unparsed++;
      continue;
    }

    const subject = header(message.payload, 'Subject');
    const sender = header(message.payload, 'From');
    const body = gmailBody(message.payload);
    const combined = `${subject}\n${message.snippet || ''}\n${body}`;

    // Final guard: even if Gmail search matched loosely, never import merchant
    // receipts, newsletters or other non-bank email.
    if (!isBankSender(sender) || !isBankTransactionContent(combined, subject)) {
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

    const merchant = inferMerchant(combined, subject, type);
    // Card purchases are imported one by one, so the card bill payment would count the same money twice.
    if (merchant === 'Credit card bill payment') {
      await markIgnored(env, user.id, messageId);
      ignoredNonBank++;
      continue;
    }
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
    // A learned rule wins; otherwise the merchant name picks one of the user's categories (never the email's other text).
    const guessed = rule ? null : categoryForMerchant(categories, normalized.name, merchant, type);
    const category = rule ? { id: rule.categoryId } : guessed;
    const confidence = category ? 'high' : 'medium';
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
      txId, user.id, amount, type, subject || merchant, displayName(merchant), merchant, normalized.key, occurredAt,
      category?.id || null, rule?.subcategoryId || null, rule ? 'rule' : null,
      accountId, 'Imported from bank email', now, now,
    );

    const importedMessageWrite = existingMessage
      ? env.DB.prepare(`
          UPDATE imported_messages
          SET sender = ?, subject = ?, confidence = ?, transaction_id = ?, dedupe_key = ?, parser_version = ${PARSER_VERSION}
          WHERE id = ?
        `).bind(
          sender, subject, confidence, txId, dedupeKey, existingMessage.id,
        )
      : env.DB.prepare(`
          INSERT INTO imported_messages (
            id, user_id, provider, provider_message_id, sender, subject,
            confidence, transaction_id, dedupe_key, parser_version
          ) VALUES (?, ?, 'gmail', ?, ?, ?, ?, ?, ?, ${PARSER_VERSION})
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

  // Re-read the emails behind Review items imported by an older parser, with the rest of the fetch budget.
  let repaired = 0;
  let removedNonTransactions = removedEmi;
  {
    const budget = MAX_MESSAGE_FETCHES - gmailFetches;
    const stale = (await env.DB.prepare(`
      SELECT im.id AS message_row_id, im.provider_message_id, t.id AS transaction_id, t.type, t.account_id, t.merchant, t.merchant_raw
      FROM imported_messages im JOIN transactions t ON t.id = im.transaction_id AND t.user_id = im.user_id
      WHERE im.user_id = ? AND im.provider = 'gmail' AND im.parser_version < ? AND t.review_status = 'PENDING'
      ORDER BY t.occurred_at DESC LIMIT ?
    `).bind(user.id, PARSER_VERSION, budget + 1).all<Row>()).results;
    if (stale.length > budget) more = true;
    const batch = stale.slice(0, Math.max(0, budget));
    gmailFetches += batch.length;
    const fetched = await fetchMessages(token, batch.map(row => row.provider_message_id), true);
    for (const row of batch) {
      const outcome = await reparseImportedMessage(env, user.id, row, fetched.get(row.provider_message_id));
      if (outcome === 'removed') removedNonTransactions++;
      if (outcome === 'renamed') repaired++;
    }
  }

  const recategorized = await recategorizePending(env, user.id, categories);

  await env.DB.prepare('UPDATE user_auth SET last_sync_at = ? WHERE user_id = ?')
    .bind(new Date().toISOString(), user.id).run();

  return {
    recategorized,
    repaired,
    removedNonTransactions,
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
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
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
        const message = error instanceof Error ? error.message : 'Gmail sync failed';
        // Gmail allows a limited number of reads per minute; several syncs in a row can hit it.
        if (/quota|rate limit|too many requests/i.test(message)) {
          return json({ error: 'Gmail needs a short break — wait a minute, then tap Sync again.' }, 429);
        }
        return json({ error: message }, 500);
      }
    }

    // The original bank email behind an imported transaction, for the signed-in owner only: lets them check a doubtful
    // Review item. Text only (no HTML, attachments or other headers), capped in length.
    const emailMatch = url.pathname.match(/^\/transactions\/([^/]+)\/email$/);
    if (request.method === 'GET' && emailMatch) {
      try {
        const user = await currentUser(request, env);
        if (!user) return json({ error: 'Authentication required' }, 401);
        const row = await env.DB.prepare(`
          SELECT im.provider_message_id FROM imported_messages im JOIN transactions t ON t.id = im.transaction_id AND t.user_id = im.user_id
          WHERE t.id = ? AND t.user_id = ? AND im.provider = 'gmail' LIMIT 1
        `).bind(decodeURIComponent(emailMatch[1]), user.id).first<Row>();
        if (!row) return json({ error: 'No email for this transaction' }, 404);
        const token = await getFreshAccessToken(env, user.id);
        const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${row.provider_message_id}?format=full`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) });
        if (!response.ok) return json({ error: response.status === 404 ? 'The email is no longer in Gmail' : 'Could not read the email' }, response.status === 404 ? 404 : 502);
        const message: any = await response.json();
        const text = gmailBody(message.payload).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
        return json({
          subject: header(message.payload, 'Subject'), from: header(message.payload, 'From'),
          date: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : null, text,
        }, 200);
      } catch (error) {
        console.error('Email preview failed', error);
        return json({ error: error instanceof Error ? error.message : 'Could not read the email' }, 500);
      }
    }

    return app.fetch(request, env);
  },
};
