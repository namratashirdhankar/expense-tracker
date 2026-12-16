interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
}

type Row = Record<string, any>;

type AuthUser = {
  id: string;
  name: string;
  email: string;
  picture?: string | null;
};

const SESSION_COOKIE = 'ep_session';
const OAUTH_STATE_COOKIE = 'ep_oauth_state';

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
});

const redirect = (location: string, headers: Record<string, string> = {}) => new Response(null, {
  status: 302,
  headers: { location, ...headers },
});

function cookieValue(request: Request, name: string) {
  const cookie = request.headers.get('cookie') || '';
  for (const part of cookie.split(';')) {
    const [key, ...value] = part.trim().split('=');
    if (key === name) return decodeURIComponent(value.join('='));
  }
  return null;
}

function secureCookie(name: string, value: string, maxAge: number) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

async function currentUser(request: Request, env: Env): Promise<AuthUser | null> {
  const sessionId = cookieValue(request, SESSION_COOKIE);
  if (!sessionId) return null;
  const now = new Date().toISOString();
  const row = await env.DB.prepare(`
    SELECT u.id, u.name, u.email, ua.picture_url AS picture
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    LEFT JOIN user_auth ua ON ua.user_id = u.id
    WHERE s.id = ? AND s.expires_at > ?
  `).bind(sessionId, now).first<Row>();
  if (!row) return null;
  return { id: row.id, name: row.name, email: row.email, picture: row.picture };
}

async function createSession(env: Env, userId: string) {
  const id = crypto.randomUUID() + crypto.randomUUID().replaceAll('-', '');
  const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(id, userId, expires).run();
  return id;
}

async function encryptionKey(env: Env) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.TOKEN_ENCRYPTION_KEY));
  return crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function bytesToBase64(bytes: Uint8Array) {
  let raw = '';
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw);
}

function base64ToBytes(value: string) {
  const raw = atob(value);
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

async function encryptSecret(env: Env, value: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await encryptionKey(env);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value));
  return { ciphertext: bytesToBase64(new Uint8Array(encrypted)), iv: bytesToBase64(iv) };
}

async function decryptSecret(env: Env, ciphertext: string, iv: string) {
  const key = await encryptionKey(env);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(iv) }, key, base64ToBytes(ciphertext));
  return new TextDecoder().decode(decrypted);
}

async function ensureDefaultCategories(env: Env, userId: string) {
  const defaults = [
    ['Food', '🍔', 'expense'],
    ['Shopping', '🛍️', 'expense'],
    ['Travel', '✈️', 'expense'],
    ['Bills', '💳', 'expense'],
    ['Investment', '📈', 'expense'],
    ['Salary', '💼', 'income'],
    ['Other', '✨', 'expense'],
  ];
  for (const [name, icon, kind] of defaults) {
    await env.DB.prepare(`
      INSERT OR IGNORE INTO categories (id, user_id, name, icon, kind, archived)
      VALUES (?, ?, ?, ?, ?, 0)
    `).bind(crypto.randomUUID(), userId, name, icon, kind).run();
  }
}

async function categoriesForUser(env: Env, userId: string) {
  const categories = (await env.DB.prepare('SELECT id, name, icon, kind, monthly_limit AS monthlyLimit FROM categories WHERE user_id = ? AND archived = 0 ORDER BY name').bind(userId).all<Row>()).results;
  for (const category of categories) {
    category.subcategories = (await env.DB.prepare('SELECT id, name, monthly_limit AS monthlyLimit FROM subcategories WHERE category_id = ? ORDER BY name').bind(category.id).all<Row>()).results;
  }
  return categories;
}

async function friendsForUser(env: Env, userId: string) {
  return (await env.DB.prepare(`
    SELECT f.id, f.name, f.email, f.avatar_seed AS avatarSeed,
      COALESCE(SUM(CASE WHEN ts.is_user = 0 AND t.type = 'FRIEND_EXPENSE' THEN ts.amount ELSE 0 END), 0) AS owed
    FROM friends f
    LEFT JOIN transaction_splits ts ON ts.friend_id = f.id
    LEFT JOIN transactions t ON t.id = ts.transaction_id
    WHERE f.user_id = ?
    GROUP BY f.id
    ORDER BY f.name
  `).bind(userId).all<Row>()).results;
}

async function transactionById(env: Env, id: string) {
  const tx = await env.DB.prepare(`
    SELECT t.*, c.name AS category_name, c.icon AS category_icon,
      s.name AS subcategory_name, a.name AS account_name, a.masked_id AS account_masked_id
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN subcategories s ON s.id = t.subcategory_id
    LEFT JOIN accounts a ON a.id = t.account_id
    WHERE t.id = ?
  `).bind(id).first<Row>();
  if (!tx) return null;
  const splits = (await env.DB.prepare(`
    SELECT ts.id, ts.label, ts.amount, ts.is_user AS isUser, ts.friend_id AS friendId, f.name AS friendName
    FROM transaction_splits ts LEFT JOIN friends f ON f.id = ts.friend_id
    WHERE ts.transaction_id = ? ORDER BY ts.id
  `).bind(id).all<Row>()).results.map((s) => ({
    id: s.id,
    label: s.label,
    amount: Number(s.amount),
    isUser: Boolean(s.isUser),
    friendId: s.friendId,
    friend: s.friendId ? { name: s.friendName } : undefined,
  }));
  return {
    id: tx.id,
    userId: tx.user_id,
    amount: Number(tx.amount),
    currency: tx.currency,
    type: tx.type,
    reviewStatus: tx.review_status,
    description: tx.description,
    merchant: tx.merchant,
    occurredAt: tx.occurred_at,
    note: tx.note,
    category: tx.category_id ? { id: tx.category_id, name: tx.category_name, icon: tx.category_icon } : null,
    subcategory: tx.subcategory_id ? { id: tx.subcategory_id, name: tx.subcategory_name } : null,
    account: tx.account_id ? { id: tx.account_id, name: tx.account_name, maskedId: tx.account_masked_id } : null,
    splits,
  };
}

async function allTransactions(env: Env, userId: string) {
  const ids = (await env.DB.prepare('SELECT id FROM transactions WHERE user_id = ? ORDER BY occurred_at DESC, created_at DESC').bind(userId).all<Row>()).results;
  return Promise.all(ids.map((row) => transactionById(env, row.id)));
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

function gmailBody(payload: any): string {
  if (!payload) return '';
  if (payload.body?.data) return decodeBase64Url(payload.body.data);
  const parts = Array.isArray(payload.parts) ? payload.parts : [];
  const text = parts.find((p: any) => p.mimeType === 'text/plain');
  if (text) return gmailBody(text);
  const html = parts.find((p: any) => p.mimeType === 'text/html');
  if (html) return gmailBody(html).replace(/<[^>]+>/g, ' ');
  return parts.map(gmailBody).join(' ');
}

function header(payload: any, name: string) {
  return (payload?.headers || []).find((h: any) => String(h.name).toLowerCase() === name.toLowerCase())?.value || '';
}

function extractAmount(text: string) {
  const patterns = [
    /₹\s*([\d,]+(?:\.\d{1,2})?)/i,
    /(?:INR|Rs\.?|Rupees)\s*[:.]?\s*([\d,]+(?:\.\d{1,2})?)/i,
    /(?:amount|amt)\s*(?:of|:|-)?\s*(?:INR|Rs\.?|₹)?\s*([\d,]+(?:\.\d{1,2})?)/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return Number(match[1].replaceAll(',', ''));
  }
  return null;
}

function inferType(text: string) {
  const lower = text.toLowerCase();
  if (/credited|credit of|salary|refund|reversal|cashback|received/.test(lower)) return 'INCOME';
  if (/debited|spent|purchase|paid|payment|withdrawn|withdrawal|transaction of/.test(lower)) return 'EXPENSE';
  return null;
}

function inferMerchant(text: string, subject: string) {
  const clean = text.replace(/\s+/g, ' ');
  const patterns = [
    /(?:at|to)\s+([A-Z][A-Za-z0-9& ._-]{2,35}?)(?:\s+on|\s+using|\s+via|\.|,|$)/,
    /merchant\s*[:.-]\s*([A-Za-z0-9& ._-]{2,40})/i,
  ];
  for (const pattern of patterns) {
    const match = clean.match(pattern);
    if (match) return match[1].trim();
  }
  return subject.replace(/transaction|payment|debit|credit|alert|notification/gi, '').replace(/[-:|]/g, ' ').trim().slice(0, 50) || 'Email transaction';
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
  if (lower.includes('sbi')) return 'SBI';
  return sender.match(/@([^.>]+)/)?.[1]?.toUpperCase() || 'Email';
}

async function accountForSender(env: Env, userId: string, sender: string) {
  const provider = providerFromSender(sender);
  const existing = await env.DB.prepare('SELECT id FROM accounts WHERE user_id = ? AND provider = ? LIMIT 1').bind(userId, provider).first<Row>();
  if (existing) return existing.id as string;
  const id = crypto.randomUUID();
  await env.DB.prepare(`
    INSERT INTO accounts (id, user_id, name, type, provider, active)
    VALUES (?, ?, ?, 'email_import', ?, 1)
  `).bind(id, userId, `${provider} alerts`, provider).run();
  return id;
}

async function getFreshAccessToken(env: Env, userId: string) {
  const auth = await env.DB.prepare('SELECT refresh_token_ciphertext, refresh_token_iv FROM user_auth WHERE user_id = ?').bind(userId).first<Row>();
  if (!auth?.refresh_token_ciphertext || !auth?.refresh_token_iv) throw new Error('Gmail is not connected. Sign in with Google again.');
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
  const tokens: any = await response.json();
  if (!response.ok || !tokens.access_token) throw new Error(tokens.error_description || 'Unable to refresh Google access');
  return tokens.access_token as string;
}

async function syncGmail(env: Env, user: AuthUser, accessToken?: string) {
  const token = accessToken || await getFreshAccessToken(env, user.id);
  const query = 'newer_than:90d (subject:(transaction OR spent OR debited OR credited OR purchase OR payment OR salary OR refund OR withdrawal) OR "INR" OR "Rs.")';
  const listResponse = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=100&q=${encodeURIComponent(query)}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const list: any = await listResponse.json();
  if (!listResponse.ok) throw new Error(list.error?.message || 'Unable to read Gmail');

  let imported = 0;
  let skipped = 0;
  for (const item of list.messages || []) {
    const exists = await env.DB.prepare('SELECT id FROM imported_messages WHERE user_id = ? AND provider = ? AND provider_message_id = ?')
      .bind(user.id, 'gmail', item.id).first<Row>();
    if (exists) { skipped++; continue; }

    const messageResponse = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${item.id}?format=full`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const message: any = await messageResponse.json();
    if (!messageResponse.ok) { skipped++; continue; }

    const subject = header(message.payload, 'Subject');
    const sender = header(message.payload, 'From');
    const body = gmailBody(message.payload);
    const combined = `${subject}\n${body}`;
    const amount = extractAmount(combined);
    const type = inferType(combined);
    if (!amount || !type || amount <= 0) {
      await env.DB.prepare(`
        INSERT OR IGNORE INTO imported_messages (id, user_id, provider, provider_message_id, sender, subject, confidence)
        VALUES (?, ?, 'gmail', ?, ?, ?, 'low')
      `).bind(crypto.randomUUID(), user.id, item.id, sender, subject).run();
      skipped++;
      continue;
    }

    const merchant = inferMerchant(combined, subject);
    const categoryName = categoryNameFor(merchant, combined, type);
    const category = await env.DB.prepare('SELECT id FROM categories WHERE user_id = ? AND name = ? LIMIT 1').bind(user.id, categoryName).first<Row>();
    const accountId = await accountForSender(env, user.id, sender);
    const occurredAt = message.internalDate ? new Date(Number(message.internalDate)).toISOString() : new Date().toISOString();
    const txId = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.DB.prepare(`
      INSERT INTO transactions (id, user_id, amount, currency, type, review_status, description, merchant, occurred_at, category_id, account_id, note, created_at, updated_at)
      VALUES (?, ?, ?, 'INR', ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(txId, user.id, amount, type, subject || merchant, merchant, occurredAt, category?.id || null, accountId, 'Imported from Gmail', now, now).run();

    await env.DB.prepare(`
      INSERT INTO imported_messages (id, user_id, provider, provider_message_id, sender, subject, confidence, transaction_id)
      VALUES (?, ?, 'gmail', ?, ?, ?, ?, ?)
    `).bind(crypto.randomUUID(), user.id, item.id, sender, subject, categoryName === 'Other' ? 'medium' : 'high', txId).run();
    imported++;
  }

  await env.DB.prepare('UPDATE user_auth SET last_sync_at = ? WHERE user_id = ?').bind(new Date().toISOString(), user.id).run();
  return { imported, skipped, checked: (list.messages || []).length };
}

const PUBLIC_ASSETS = new Set(['/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png']);

export function privacyPage() {
  return new Response(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy policy · ExpensePilot</title>
<style>body{margin:0;font-family:Inter,ui-sans-serif,system-ui;background:#f8f1e5;color:#173b2f;line-height:1.6;padding:24px}main{max-width:720px;margin:0 auto;background:#fffaf1;border:1px solid #eadfce;border-radius:24px;padding:32px}h1{font-family:Georgia,serif}h2{font-size:18px;margin-top:28px}a{color:#173b2f}</style>
</head><body><main>
<h1>ExpensePilot privacy policy</h1>
<p>Last updated: 16 December 2026</p>
<p>ExpensePilot is a personal expense tracker. This policy explains what data it uses and why.</p>
<h2>What we access</h2>
<p>When you sign in with Google, ExpensePilot receives your name, email address and profile picture. If you allow Gmail access, it reads (read-only) transaction-alert emails sent by banks and card issuers to find the amount, merchant and date of each transaction.</p>
<h2>What we store</h2>
<p>We store your profile, the transactions, categories, accounts and notes you create, and the transactions found in bank alert emails. For bank emails we keep the sender and subject so the same email is not imported twice. For any other email we keep only Gmail's message ID, never its content, sender or subject.</p>
<h2>What we never do</h2>
<p>ExpensePilot cannot send, change or delete your email. We do not sell your data, use it for advertising, or share it with anyone. Google user data is used only to provide the features you see in the app, in line with the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including its Limited Use requirements.</p>
<h2>Where data lives</h2>
<p>Data is stored in a Cloudflare D1 database and Google tokens are kept on the server, never in your browser. All traffic uses HTTPS.</p>
<h2>Your choices</h2>
<p>You can remove transactions and categories in the app at any time. You can revoke Gmail access at <a href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</a>. To delete your account and all its data, email the address shown on the Google sign-in screen for this app.</p>
<p><a href="/">Back to ExpensePilot</a></p>
</main></body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' },
  });
}

function loginPage() {
  return new Response(`<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ExpensePilot</title><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#0d5947">
<style>
*{box-sizing:border-box}body{margin:0;font-family:Inter,ui-sans-serif,system-ui;background:#f8f1e5;color:#173b2f;min-height:100vh;display:grid;place-items:center;padding:24px}.card{width:min(430px,100%);background:#fffaf1;border:1px solid #eadfce;border-radius:32px;padding:42px 32px;box-shadow:0 20px 60px rgba(43,59,47,.12);text-align:center}.logo{font-size:31px;font-weight:800;margin-bottom:8px}.logo span{color:#eb6f62}.leaf{font-size:52px;margin:12px 0}.card h1{font-family:Georgia,serif;font-size:36px;line-height:1.05;margin:12px 0}.card p{color:#65746d;line-height:1.6;margin:0 auto 28px;max-width:320px}.google{display:flex;align-items:center;justify-content:center;gap:12px;width:100%;padding:15px 18px;border-radius:16px;border:1px solid #d9d9d9;background:white;font-weight:700;font-size:16px;color:#24352f;text-decoration:none}.google:hover{background:#fafafa}.g{font:700 21px Arial;color:#4285f4}.note{font-size:12px;color:#87918c;margin-top:18px}
</style></head><body><main class="card"><div class="logo">Expense<span>Pilot</span></div><div class="leaf">🌿</div><h1>Your money,<br>automatically organized.</h1><p>Sign in with Google once. ExpensePilot securely reads transaction-alert emails and puts them in your review inbox.</p><a class="google" href="/auth/google"><span class="g">G</span> Continue with Google</a><div class="note">Read-only Gmail access · We cannot send or delete email · <a href="/privacy">Privacy policy</a></div></main></body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function handleAuth(request: Request, env: Env) {
  const url = new URL(request.url);
  if (url.pathname === '/auth/google') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.TOKEN_ENCRYPTION_KEY) {
      return new Response('Google authentication is not configured yet.', { status: 503 });
    }
    const state = crypto.randomUUID();
    const callback = `${url.origin}/auth/google/callback`;
    const google = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    google.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
    google.searchParams.set('redirect_uri', callback);
    google.searchParams.set('response_type', 'code');
    google.searchParams.set('scope', 'openid email profile https://www.googleapis.com/auth/gmail.readonly');
    google.searchParams.set('access_type', 'offline');
    google.searchParams.set('prompt', 'consent');
    google.searchParams.set('state', state);
    return redirect(google.toString(), { 'set-cookie': secureCookie(OAUTH_STATE_COOKIE, state, 600) });
  }

  if (url.pathname === '/auth/google/callback') {
    const state = url.searchParams.get('state');
    const expected = cookieValue(request, OAUTH_STATE_COOKIE);
    const code = url.searchParams.get('code');
    if (!state || !expected || state !== expected || !code) return new Response('Invalid Google sign-in response.', { status: 400 });

    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        code,
        grant_type: 'authorization_code',
        redirect_uri: `${url.origin}/auth/google/callback`,
      }),
    });
    const tokens: any = await tokenResponse.json();
    if (!tokenResponse.ok || !tokens.access_token) return new Response(tokens.error_description || 'Google sign-in failed.', { status: 400 });

    const profileResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    const profile: any = await profileResponse.json();
    if (!profileResponse.ok || !profile.email || !profile.sub) return new Response('Unable to read Google profile.', { status: 400 });

    let user = await env.DB.prepare('SELECT id, name, email FROM users WHERE email = ?').bind(profile.email).first<Row>();
    if (!user) {
      const id = crypto.randomUUID();
      await env.DB.prepare('INSERT INTO users (id, name, email) VALUES (?, ?, ?)').bind(id, profile.name || profile.email.split('@')[0], profile.email).run();
      user = { id, name: profile.name || profile.email.split('@')[0], email: profile.email };
    } else {
      await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(profile.name || user.name, user.id).run();
    }

    await ensureDefaultCategories(env, user.id);
    let encrypted: { ciphertext: string; iv: string } | null = null;
    if (tokens.refresh_token) encrypted = await encryptSecret(env, tokens.refresh_token);
    const existingAuth = await env.DB.prepare('SELECT user_id FROM user_auth WHERE user_id = ?').bind(user.id).first<Row>();
    if (existingAuth) {
      await env.DB.prepare(`
        UPDATE user_auth SET google_sub = ?, picture_url = ?,
          refresh_token_ciphertext = COALESCE(?, refresh_token_ciphertext),
          refresh_token_iv = COALESCE(?, refresh_token_iv), gmail_connected_at = COALESCE(gmail_connected_at, ?)
        WHERE user_id = ?
      `).bind(profile.sub, profile.picture || null, encrypted?.ciphertext || null, encrypted?.iv || null, new Date().toISOString(), user.id).run();
    } else {
      await env.DB.prepare(`
        INSERT INTO user_auth (user_id, google_sub, picture_url, refresh_token_ciphertext, refresh_token_iv, gmail_connected_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(user.id, profile.sub, profile.picture || null, encrypted?.ciphertext || null, encrypted?.iv || null, new Date().toISOString()).run();
    }

    const authUser: AuthUser = { id: user.id, name: profile.name || user.name, email: profile.email, picture: profile.picture || null };
    try { await syncGmail(env, authUser, tokens.access_token); } catch (error) { console.error('Initial Gmail sync failed', error); }
    const session = await createSession(env, user.id);
    // Set exactly one cookie in this response. The short-lived OAuth state cookie
    // can expire naturally; combining multiple cookies in one Set-Cookie header
    // is not reliably accepted by browsers.
    return redirect('/', {
      'set-cookie': secureCookie(SESSION_COOKIE, session, 30 * 24 * 60 * 60),
    });
  }

  if (url.pathname === '/auth/logout') {
    const session = cookieValue(request, SESSION_COOKIE);
    if (session) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session).run();
    return redirect('/', { 'set-cookie': secureCookie(SESSION_COOKIE, '', 0) });
  }

  if (url.pathname === '/auth/me') {
    const user = await currentUser(request, env);
    return user ? json({ authenticated: true, user }) : json({ authenticated: false }, 401);
  }

  return json({ error: 'Not found' }, 404);
}

async function handleApi(request: Request, env: Env, user: AuthUser): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === 'POST' && path === '/gmail/sync') {
    const result = await syncGmail(env, user);
    return json(result);
  }

  if (request.method === 'GET' && path === '/bootstrap') {
    const [categories, accounts, friends, auth] = await Promise.all([
      categoriesForUser(env, user.id),
      env.DB.prepare('SELECT id, name, type, provider, masked_id AS maskedId FROM accounts WHERE user_id = ? AND active = 1 ORDER BY name').bind(user.id).all<Row>().then(r => r.results),
      friendsForUser(env, user.id),
      env.DB.prepare('SELECT last_sync_at AS lastSyncAt, gmail_connected_at AS gmailConnectedAt FROM user_auth WHERE user_id = ?').bind(user.id).first<Row>(),
    ]);
    return json({ user, categories, accounts, friends, gmail: auth || null });
  }

  if (request.method === 'GET' && path === '/dashboard') {
    const transactions = await allTransactions(env, user.id);
    let income = 0, expenses = 0, investments = 0, receivable = 0;
    for (const tx of transactions.filter(Boolean) as any[]) {
      if (tx.reviewStatus !== 'APPROVED') continue;
      if (tx.type === 'INCOME') income += tx.amount;
      if (tx.type === 'INVESTMENT') investments += tx.amount;
      if (tx.type === 'EXPENSE') expenses += tx.amount;
      if (tx.type === 'FRIEND_EXPENSE') {
        const mySplit = tx.splits.find((split: any) => split.isUser);
        expenses += mySplit ? Number(mySplit.amount) : tx.amount;
        receivable += tx.splits.filter((split: any) => !split.isUser).reduce((sum: number, split: any) => sum + Number(split.amount), 0);
      }
    }
    const pending = Number((await env.DB.prepare("SELECT COUNT(*) AS count FROM transactions WHERE user_id = ? AND review_status = 'PENDING'").bind(user.id).first<Row>())?.count || 0);
    // No fake fallback limit: the user sets one (app-main.ts serves the live /dashboard with the stored limit).
    return json({ income, expenses, investments, saved: income - expenses - investments, receivable, payable: 0, pending, budget: null, budgetUsedPercent: 0, recent: transactions.slice(0, 6) });
  }

  if (request.method === 'GET' && path === '/review') {
    const rows = (await env.DB.prepare("SELECT id FROM transactions WHERE user_id = ? AND review_status = 'PENDING' ORDER BY occurred_at DESC").bind(user.id).all<Row>()).results;
    const items = [];
    for (const row of rows) {
      const tx: any = await transactionById(env, row.id);
      const imported = await env.DB.prepare('SELECT confidence, sender, subject FROM imported_messages WHERE transaction_id = ?').bind(row.id).first<Row>();
      items.push({ ...tx, importedMessage: imported || undefined });
    }
    return json(items);
  }

  const approveMatch = path.match(/^\/review\/([^/]+)\/approve$/);
  if (request.method === 'PATCH' && approveMatch) {
    const result = await env.DB.prepare("UPDATE transactions SET review_status = 'APPROVED', updated_at = ? WHERE id = ? AND user_id = ?").bind(new Date().toISOString(), approveMatch[1], user.id).run();
    if (!result.meta.changes) return json({ error: 'Transaction not found' }, 404);
    return json({ ok: true });
  }

  if (request.method === 'GET' && path === '/transactions') return json(await allTransactions(env, user.id));

  if (request.method === 'POST' && path === '/transactions') {
    const body: any = await request.json();
    const id = crypto.randomUUID();
    const type = Array.isArray(body.split) && body.split.length ? 'FRIEND_EXPENSE' : (body.type || 'EXPENSE');
    const now = new Date().toISOString();
    await env.DB.prepare(`
      INSERT INTO transactions (id, user_id, amount, currency, type, review_status, description, merchant, occurred_at, category_id, subcategory_id, account_id, note, created_at, updated_at)
      VALUES (?, ?, ?, 'INR', ?, 'APPROVED', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(id, user.id, Number(body.amount), type, body.description || 'Transaction', body.merchant || null, body.occurredAt || now, body.categoryId || null, body.subcategoryId || null, body.accountId || null, body.note || null, now, now).run();
    if (Array.isArray(body.split)) {
      for (const split of body.split) {
        await env.DB.prepare('INSERT INTO transaction_splits (id, transaction_id, friend_id, label, amount, is_user) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(crypto.randomUUID(), id, split.friendId || null, split.label, Number(split.amount), split.isUser ? 1 : 0).run();
      }
    }
    return json(await transactionById(env, id), 201);
  }

  if (request.method === 'GET' && path === '/categories') return json(await categoriesForUser(env, user.id));

  if (request.method === 'POST' && path === '/categories') {
    const body: any = await request.json();
    const name = String(body.name || '').trim();
    if (!name) return json({ error: 'Category name is required' }, 400);
    const existing = await env.DB.prepare('SELECT id, archived FROM categories WHERE user_id = ? AND lower(name) = lower(?)').bind(user.id, name).first<Row>();
    if (existing && !Number(existing.archived)) return json({ error: 'Category already exists' }, 409);
    if (existing) {
      // A removed (archived) category with this name comes back, with its subcategories and history.
      await env.DB.prepare('UPDATE categories SET archived = 0 WHERE id = ? AND user_id = ?').bind(existing.id, user.id).run();
      const categories = await categoriesForUser(env, user.id);
      return json(categories.find(c => c.id === existing.id), 201);
    }
    const id = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO categories (id, user_id, name, icon, kind, monthly_limit, archived) VALUES (?, ?, ?, ?, ?, ?, 0)')
      .bind(id, user.id, name, body.icon || '✨', body.kind || 'expense', body.monthlyLimit ? Number(body.monthlyLimit) : null).run();
    if (body.subcategory) {
      await env.DB.prepare('INSERT INTO subcategories (id, category_id, name, monthly_limit) VALUES (?, ?, ?, NULL)').bind(crypto.randomUUID(), id, String(body.subcategory)).run();
    }
    const categories = await categoriesForUser(env, user.id);
    return json(categories.find(c => c.id === id), 201);
  }

  if (request.method === 'GET' && path === '/friends') return json(await friendsForUser(env, user.id));
  return json({ error: 'Not found' }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      const url = new URL(request.url);
      if (url.pathname === '/health') return json({ ok: true, runtime: 'cloudflare-worker', database: 'd1', auth: 'google' });
      if (url.pathname.startsWith('/auth/')) return await handleAuth(request, env);
      if (url.pathname === '/privacy' && request.method === 'GET') return privacyPage();
      // Install files must load without a session: browsers fetch the manifest and icons without cookies.
      if (request.method === 'GET' && PUBLIC_ASSETS.has(url.pathname)) return env.ASSETS.fetch(request);

      const user = await currentUser(request, env);
      const apiPath = url.pathname === '/bootstrap' || url.pathname === '/dashboard' || url.pathname === '/review' || url.pathname === '/transactions' || url.pathname === '/categories' || url.pathname === '/friends' || url.pathname === '/gmail/sync' || url.pathname.startsWith('/review/');
      if (apiPath) {
        if (!user) return json({ error: 'Authentication required' }, 401);
        return await handleApi(request, env, user);
      }

      if (!user && request.method === 'GET') return loginPage();
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error(error);
      return json({ error: error instanceof Error ? error.message : 'Unexpected error' }, 500);
    }
  },
};
