import app from './main';
import { agentRequest, cleanupAgentData } from './agent';
import { agentPlatformRequest, platformToken } from './agent-platform';
import { agentToolsRequest } from './agent-tools';
import { normalizeMerchant } from './merchant';
import { cleanupRuleApplications, findRule, isMerchantRulesPath, learnFromCategoryChange, merchantRulesRequest } from './merchant-rules';
import { currentMonth, friendBalanceSql, isUserFeaturesPath, userFeaturesRequest } from './user-features';
import { istMonthSql } from './ist';
import { insightsRequest, isInsightsPath } from './insights-routes';
import { isTagsPath, tagsRequest, topTagSpend } from './tags';
import { isStatementImportPath, statementImportRequest } from './statement-import';

interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  TOKEN_ENCRYPTION_KEY: string;
  OPENAI_API_KEY?: string;
  OPENAI_MODEL?: string;
  OPENAI_BASE_URL?: string;
  AGENT_PLATFORM_URL?: string;
  AGENT_SHARED_SECRET?: string;
}

type Row = Record<string, any>;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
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

async function userIdForRequest(request: Request, env: Env) {
  const sessionId = cookieValue(request, 'ep_session');
  if (!sessionId) return null;
  const row = await env.DB.prepare(`
    SELECT user_id FROM sessions
    WHERE id = ? AND expires_at > ?
  `).bind(sessionId, new Date().toISOString()).first<Row>();
  return row?.user_id as string | undefined || null;
}

async function getLimit(env: Env, userId: string) {
  const row = await env.DB.prepare(
    'SELECT monthly_spending_limit AS monthlySpendingLimit FROM user_settings WHERE user_id = ?',
  ).bind(userId).first<Row>();
  return row?.monthlySpendingLimit == null ? null : Number(row.monthlySpendingLimit);
}

async function categoriesForUser(env: Env, userId: string) {
  const categories = (await env.DB.prepare(`
    SELECT id, name, icon, kind, monthly_limit AS monthlyLimit
    FROM categories WHERE user_id = ? AND archived = 0 ORDER BY name
  `).bind(userId).all<Row>()).results;
  for (const category of categories) {
    category.subcategories = (await env.DB.prepare(`
      SELECT id, name, monthly_limit AS monthlyLimit
      FROM subcategories WHERE category_id = ? ORDER BY name
    `).bind(category.id).all<Row>()).results;
  }
  return categories;
}

async function friendsForUser(env: Env, userId: string) {
  const rows = (await env.DB.prepare(`
    SELECT f.id, f.name, f.email, f.phone, f.avatar_seed AS avatarSeed,
      ${friendBalanceSql} AS balance
    FROM friends f
    WHERE f.user_id = ?
    ORDER BY f.name
  `).bind(userId).all<Row>()).results;

  return rows.map(row => {
    const balance = Math.round(Number(row.balance || 0) * 100) / 100;
    return {
      id: row.id,
      name: row.name,
      email: row.email || null,
      phone: row.phone || null,
      avatarSeed: row.avatarSeed || row.name,
      balance,
      owed: Math.max(0, balance),
      owes: Math.max(0, -balance),
    };
  });
}

async function transactionsForUser(env: Env, userId: string, reviewStatus?: string) {
  const txSql = `
    SELECT
      t.id, t.user_id, t.amount, t.currency, t.type, t.review_status,
      t.description, t.merchant, t.merchant_raw, t.occurred_at, t.note, t.category_source,
      t.category_id, c.name AS category_name, c.icon AS category_icon,
      t.subcategory_id, s.name AS subcategory_name,
      t.account_id, a.name AS account_name, a.masked_id AS account_masked_id,
      t.transfer_account_id, ta.name AS transfer_account_name, ta.masked_id AS transfer_account_masked_id,
      t.paid_by_friend_id, pf.name AS payer_name,
      im.confidence AS import_confidence, im.sender AS import_sender, im.subject AS import_subject
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN subcategories s ON s.id = t.subcategory_id
    LEFT JOIN accounts a ON a.id = t.account_id
    LEFT JOIN accounts ta ON ta.id = t.transfer_account_id
    LEFT JOIN friends pf ON pf.id = t.paid_by_friend_id
    LEFT JOIN imported_messages im ON im.transaction_id = t.id
    WHERE t.user_id = ? ${reviewStatus ? 'AND t.review_status = ?' : ''}
    ORDER BY t.occurred_at DESC, t.created_at DESC
  `;
  const txStmt = env.DB.prepare(txSql);
  const txRows = reviewStatus
    ? (await txStmt.bind(userId, reviewStatus).all<Row>()).results
    : (await txStmt.bind(userId).all<Row>()).results;

  const splitSql = `
    SELECT ts.id, ts.transaction_id, ts.label, ts.amount, ts.is_user,
      ts.friend_id, f.name AS friend_name
    FROM transaction_splits ts
    JOIN transactions t ON t.id = ts.transaction_id
    LEFT JOIN friends f ON f.id = ts.friend_id
    WHERE t.user_id = ? ${reviewStatus ? 'AND t.review_status = ?' : ''}
    ORDER BY ts.id
  `;
  const splitStmt = env.DB.prepare(splitSql);
  const splitRows = reviewStatus
    ? (await splitStmt.bind(userId, reviewStatus).all<Row>()).results
    : (await splitStmt.bind(userId).all<Row>()).results;

  const splitMap = new Map<string, any[]>();
  for (const row of splitRows) {
    const list = splitMap.get(row.transaction_id) || [];
    list.push({
      id: row.id,
      label: row.label,
      amount: Number(row.amount),
      isUser: Boolean(row.is_user),
      friendId: row.friend_id || null,
      friend: row.friend_id ? { name: row.friend_name } : undefined,
    });
    splitMap.set(row.transaction_id, list);
  }

  return txRows.map(row => ({
    id: row.id,
    userId: row.user_id,
    amount: Number(row.amount),
    currency: row.currency,
    type: row.type,
    reviewStatus: row.review_status,
    description: row.description,
    merchant: row.merchant,
    merchantRaw: row.merchant_raw || null,
    occurredAt: row.occurred_at,
    note: row.note,
    categorySource: row.category_source || null,
    category: row.category_id ? { id: row.category_id, name: row.category_name, icon: row.category_icon } : null,
    subcategory: row.subcategory_id ? { id: row.subcategory_id, name: row.subcategory_name } : null,
    account: row.account_id ? { id: row.account_id, name: row.account_name, maskedId: row.account_masked_id } : null,
    transferAccount: row.transfer_account_id ? { id: row.transfer_account_id, name: row.transfer_account_name, maskedId: row.transfer_account_masked_id } : null,
    paidByFriendId: row.paid_by_friend_id || null,
    payer: row.paid_by_friend_id ? { id: row.paid_by_friend_id, name: row.payer_name } : null,
    splits: splitMap.get(row.id) || [],
    ...(row.import_confidence ? { importedMessage: { confidence: row.import_confidence, sender: row.import_sender, subject: row.import_subject } } : {}),
  }));
}

async function dashboardForUser(env: Env, userId: string) {
  const summary = await env.DB.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN review_status = 'APPROVED' AND type = 'INCOME' THEN amount ELSE 0 END), 0) AS income,
      COALESCE(SUM(CASE WHEN review_status = 'APPROVED' AND type = 'EXPENSE' THEN amount ELSE 0 END), 0) AS direct_expenses,
      COALESCE(SUM(CASE WHEN review_status = 'APPROVED' AND type = 'INVESTMENT' THEN amount ELSE 0 END), 0) AS investments,
      COALESCE(SUM(CASE WHEN review_status = 'PENDING' THEN 1 ELSE 0 END), 0) AS pending
    FROM transactions
    WHERE user_id = ?
  `).bind(userId).first<Row>();

  const shared = await env.DB.prepare(`
    SELECT COALESCE(SUM(ts.amount), 0) AS my_expense
    FROM transaction_splits ts
    JOIN transactions t ON t.id = ts.transaction_id
    WHERE t.user_id = ?
      AND t.review_status = 'APPROVED'
      AND t.type = 'FRIEND_EXPENSE'
      AND ts.is_user = 1
  `).bind(userId).first<Row>();

  const friends = await friendsForUser(env, userId);
  const receivable = friends.reduce((sum, friend) => sum + Number(friend.owed || 0), 0);
  const payable = friends.reduce((sum, friend) => sum + Number(friend.owes || 0), 0);
  const income = Number(summary?.income || 0);
  const expenses = Number(summary?.direct_expenses || 0) + Number(shared?.my_expense || 0);
  const investments = Number(summary?.investments || 0);
  const pending = Number(summary?.pending || 0);
  // No fallback limit: with none set, budget is null and the app asks the user to set one.
  const budget = await getLimit(env, userId);
  // The monthly limit is compared with this month's personal spending (same definition as category budgets).
  // Month figures use the current IST month and the same definitions as the all-time totals above.
  const month = currentMonth();
  const monthRow = await env.DB.prepare(`
    SELECT COALESCE((SELECT SUM(amount) FROM transactions WHERE user_id = ?1 AND review_status = 'APPROVED' AND type = 'INCOME' AND ${istMonthSql('occurred_at')} = ?2), 0) AS income,
      COALESCE((SELECT SUM(amount) FROM transactions WHERE user_id = ?1 AND review_status = 'APPROVED' AND type = 'EXPENSE' AND ${istMonthSql('occurred_at')} = ?2), 0)
      + COALESCE((SELECT SUM(ts.amount) FROM transaction_splits ts JOIN transactions t ON t.id = ts.transaction_id
          WHERE t.user_id = ?1 AND t.review_status = 'APPROVED' AND t.type = 'FRIEND_EXPENSE' AND ts.is_user = 1 AND ${istMonthSql('t.occurred_at')} = ?2), 0) AS spent
  `).bind(userId, month).first<Row>();
  const round2 = (value: number) => Math.round(value * 100) / 100;
  const monthIncome = round2(Number(monthRow?.income || 0));
  const monthExpenses = round2(Number(monthRow?.spent || 0));

  return {
    income,
    expenses,
    investments,
    saved: income - expenses - investments,
    receivable,
    payable,
    pending,
    pendingCount: pending,
    budget,
    month,
    monthIncome,
    monthExpenses,
    monthSaved: round2(monthIncome - monthExpenses),
    budgetUsedPercent: budget && budget > 0 ? Math.min(100, Math.round((monthExpenses / budget) * 100)) : 0,
    topTags: await topTagSpend(env.DB, userId),
  };
}

async function validateReviewCategory(env: Env, userId: string, categoryId: string, subcategoryId?: string | null) {
  const category = await env.DB.prepare(`
    SELECT id FROM categories
    WHERE id = ? AND user_id = ? AND archived = 0
  `).bind(categoryId, userId).first<Row>();
  if (!category) return { error: json({ error: 'Category not found' }, 404) };

  if (subcategoryId) {
    const subcategory = await env.DB.prepare(`
      SELECT id FROM subcategories
      WHERE id = ? AND category_id = ?
    `).bind(subcategoryId, categoryId).first<Row>();
    if (!subcategory) return { error: json({ error: 'Subcategory does not belong to this category' }, 400) };
  }

  return { categoryId, subcategoryId: subcategoryId || null };
}

async function accountOwnedByUser(env: Env, userId: string, accountId: string) {
  return env.DB.prepare('SELECT id FROM accounts WHERE id = ? AND user_id = ? AND active = 1').bind(accountId, userId).first<Row>();
}

async function friendOwnedByUser(env: Env, userId: string, friendId: string) {
  return env.DB.prepare('SELECT id, name FROM friends WHERE id = ? AND user_id = ?').bind(friendId, userId).first<Row>();
}

type NormalizedSplit = { label: string; amount: number; isUser: boolean; friendId: string | null };

/** Validates a split payload: your share exactly once, each friend once and owned by you, amounts adding up to the total. */
async function normalizeSplits(env: Env, userId: string, rawSplits: any[], amount: number): Promise<{ splits: NormalizedSplit[]; friendIds: Set<string> } | { error: Response }> {
  const splits: NormalizedSplit[] = [];
  const friendIds = new Set<string>();
  let userSplitCount = 0;
  let splitTotal = 0;
  for (const split of rawSplits) {
    const splitAmount = Number(split?.amount);
    if (!Number.isFinite(splitAmount) || splitAmount < 0) return { error: json({ error: 'Every split amount must be valid.' }, 400) };
    if (split?.isUser) {
      userSplitCount += 1;
      splits.push({ label: 'Me', amount: splitAmount, isUser: true, friendId: null });
    } else {
      const friendId = split?.friendId ? String(split.friendId) : null;
      if (!friendId) return { error: json({ error: 'Each friend split must identify a friend.' }, 400) };
      if (friendIds.has(friendId)) return { error: json({ error: 'A friend can only appear once in a split.' }, 400) };
      const friend = await friendOwnedByUser(env, userId, friendId);
      if (!friend) return { error: json({ error: 'Split friend not found.' }, 400) };
      friendIds.add(friendId);
      splits.push({ label: String(friend.name), amount: splitAmount, isUser: false, friendId });
    }
    splitTotal += splitAmount;
  }
  if (userSplitCount !== 1) return { error: json({ error: 'A split must include your share exactly once.' }, 400) };
  if (friendIds.size === 0) return { error: json({ error: 'Choose at least one friend to split with.' }, 400) };
  if (Math.abs(splitTotal - amount) > 0.01) return { error: json({ error: 'Split amounts must add up to the transaction total.' }, 400) };
  return { splits, friendIds };
}

function splitInsertStatements(env: Env, transactionId: string, splits: NormalizedSplit[]) {
  return splits.map(split => env.DB.prepare(`
    INSERT INTO transaction_splits (id, transaction_id, friend_id, label, amount, is_user)
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(crypto.randomUUID(), transactionId, split.friendId, split.label, split.amount, split.isUser ? 1 : 0));
}

// Spreadsheets run cells that start with = + - @ tab or CR as formulas. Prefix those with an apostrophe (OWASP),
// then quote the cell so commas and newlines stay inside it.
export function csvCell(value: unknown) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export default {
  // Daily Cron Trigger (wrangler.jsonc "triggers.crons"): enforce assistant data retention and drop
  // merchant-rule undo records (undo is only offered for minutes after "Apply to others").
  async scheduled(_controller: unknown, env: Env): Promise<void> {
    // Independent jobs: one failing must not skip the other (the failure still surfaces in the cron log).
    const [agent, rules] = await Promise.allSettled([cleanupAgentData(env.DB), cleanupRuleApplications(env.DB)]);
    if (agent.status === 'fulfilled') console.log('Agent retention cleanup', JSON.stringify(agent.value));
    if (rules.status === 'fulfilled') console.log('Merchant rule undo cleanup', JSON.stringify(rules.value));
    const failed = [agent, rules].find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // Browser mutations must originate from this app, including same-site sibling domains.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method) && !path.startsWith('/agent/tools/')) {
      const origin = request.headers.get('origin');
      const fetchSite = request.headers.get('sec-fetch-site');
      if ((origin && origin !== url.origin) || (!origin && fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none')) {
        return json({ error: 'Invalid request origin.' }, 403);
      }
    }

    const intercepted = path === '/agent/chat' || path === '/agent/confirm'
      || path === '/agent/status' || path.startsWith('/agent/platform/') || path.startsWith('/agent/tools/')
      || /^\/agent\/transactions\/[^/]+$/.test(path)
      || path === '/bootstrap'
      || path === '/dashboard'
      || path === '/transactions'
      || path === '/transactions/export.csv'
      || path === '/review'
      || path === '/friends'
      || path === '/settings/monthly-spending-limit'
      || /^\/friends\/[^/]+$/.test(path)
      || /^\/review\/[^/]+\/approve$/.test(path)
      || /^\/transactions\/[^/]+$/.test(path)
      || /^\/categories\/[^/]+$/.test(path)
      || /^\/review\/[^/]+\/category$/.test(path)
      || isMerchantRulesPath(path);

    // --- Insights: analytics, recurring payments, budget alerts (insights-routes.ts) ---
    if (isInsightsPath(path)) {
      try {
        const userId = await userIdForRequest(request, env);
        if (!userId) return json({ error: 'Authentication required' }, 401);
        return await insightsRequest(request, env.DB, userId);
      } catch (error) {
        console.error('ExpensePilot insights route failed', error);
        return json({ error: error instanceof Error ? error.message : 'Unexpected error' }, 500);
      }
    }
    // --- End insights ---

    // --- User features: friend settlements, data export, account deletion, category budgets (user-features.ts) ---
    if (isUserFeaturesPath(path)) {
      try {
        const userId = await userIdForRequest(request, env);
        if (!userId) return json({ error: 'Authentication required' }, 401);
        return await userFeaturesRequest(request, env.DB, userId);
      } catch (error) {
        console.error('ExpensePilot user feature route failed', error);
        return json({ error: error instanceof Error ? error.message : 'Unexpected error' }, 500);
      }
    }
    // --- End user features ---

    // --- Tags and CSV statement import (tags.ts, statement-import.ts) ---
    if (isTagsPath(path) || isStatementImportPath(path)) {
      try {
        const userId = await userIdForRequest(request, env);
        if (!userId) return json({ error: 'Authentication required' }, 401);
        return isTagsPath(path) ? await tagsRequest(request, env.DB, userId) : await statementImportRequest(request, env.DB, userId);
      } catch (error) {
        console.error('ExpensePilot tags/import route failed', error);
        return json({ error: error instanceof Error ? error.message : 'Unexpected error' }, 500);
      }
    }
    // --- End tags and statement import ---

    if (!intercepted) return app.fetch(request, env);

    try {
      // Service tools verify their own delegated credential; browser sessions cannot authorize them.
      if (path.startsWith('/agent/tools/')) return await agentToolsRequest(request, env);
      const userId = await userIdForRequest(request, env);
      if (!userId) return json({ error: 'Authentication required' }, 401);
      if (path === '/agent/status' || path.startsWith('/agent/platform/')) return await agentPlatformRequest(request, env, userId);
      if (/^\/agent\/transactions\/[^/]+$/.test(path)) {
        if (request.method !== 'GET' || url.search) return json({ error: 'Not found.' }, 404);
        if (!env.AGENT_SHARED_SECRET || env.AGENT_SHARED_SECRET.length < 32) return json({ error: 'The shared AI agent is not configured.' }, 503);
        const target = new URL(request.url);
        target.pathname = path.replace('/agent/transactions/', '/agent/tools/transactions/');
        return await agentToolsRequest(new Request(target, { headers: { authorization: `Bearer ${await platformToken(userId, env.AGENT_SHARED_SECRET)}` } }), env);
      }
      if (path === '/agent/chat' || path === '/agent/confirm') return await agentRequest(request, env, userId);
      if (isMerchantRulesPath(path)) return await merchantRulesRequest(request, env.DB, userId);

      if (request.method === 'GET' && path === '/bootstrap') {
        const [user, categories, accounts, friends, auth] = await Promise.all([
          env.DB.prepare(`
            SELECT u.name, u.email, ua.picture_url AS picture
            FROM users u LEFT JOIN user_auth ua ON ua.user_id = u.id
            WHERE u.id = ?
          `).bind(userId).first<Row>(),
          categoriesForUser(env, userId),
          env.DB.prepare(`
            SELECT id, name, type, provider, masked_id AS maskedId
            FROM accounts WHERE user_id = ? AND active = 1 ORDER BY name
          `).bind(userId).all<Row>().then(result => result.results),
          friendsForUser(env, userId),
          env.DB.prepare(`
            SELECT last_sync_at AS lastSyncAt, gmail_connected_at AS gmailConnectedAt
            FROM user_auth WHERE user_id = ?
          `).bind(userId).first<Row>(),
        ]);
        return json({ user: user || { name: 'User' }, categories, accounts, friends, gmail: auth || null });
      }

      if (request.method === 'GET' && path === '/transactions') {
        return json(await transactionsForUser(env, userId));
      }

      if (request.method === 'GET' && path === '/transactions/export.csv') {
        const transactions = await transactionsForUser(env, userId);
        const rows = [
          ['Date','Type','Status','Description','Merchant','Amount','Category','Subcategory','From account','To account','Paid by','Split details','Raw merchant'],
          ...transactions.map(tx => [
            tx.occurredAt,
            tx.type,
            tx.reviewStatus,
            tx.description,
            tx.merchant || '',
            tx.amount,
            tx.category?.name || '',
            tx.subcategory?.name || '',
            tx.account?.name || '',
            tx.transferAccount?.name || '',
            tx.payer?.name || 'Me',
            tx.splits.map((split: any) => `${split.label}: ${split.amount}`).join(' | '),
            tx.merchantRaw || '',
          ]),
        ];
        const csv = rows.map(row => row.map(csvCell).join(',')).join('\r\n');
        return new Response('\uFEFF' + csv, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="expensepilot-transactions-${new Date().toISOString().slice(0, 10)}.csv"`,
            'cache-control': 'no-store',
          },
        });
      }

      if (request.method === 'POST' && path === '/transactions') {
        const body: any = await request.json().catch(() => ({}));
        const amount = Number(body.amount);
        const description = String(body.description || '').trim();
        const requestedType = String(body.type || 'EXPENSE').toUpperCase();
        if (!Number.isFinite(amount) || amount <= 0) return json({ error: 'Enter a valid amount.' }, 400);
        if (!description) return json({ error: 'Add a description.' }, 400);
        if (!['EXPENSE','INCOME','INVESTMENT','TRANSFER'].includes(requestedType)) return json({ error: 'Invalid transaction type.' }, 400);

        let categoryId = body.categoryId ? String(body.categoryId) : null;
        let subcategoryId = body.subcategoryId ? String(body.subcategoryId) : null;
        if (categoryId) {
          const validated = await validateReviewCategory(env, userId, categoryId, subcategoryId);
          if ('error' in validated) return validated.error;
        }

        // Merchant: keep the raw text, store the normalized display name, and match rules on the key.
        const merchantRaw = body.merchant ? String(body.merchant).trim().slice(0, 200) : null;
        const merchant = normalizeMerchant(merchantRaw || description);
        // A category chosen explicitly always wins. Without one, a merchant rule pre-fills it, and the
        // transaction goes to the Review Inbox for a one-tap approval instead of being approved silently.
        const rule = categoryId ? null : await findRule(env.DB, userId, merchant.key, requestedType);
        if (rule) { categoryId = rule.categoryId; subcategoryId = rule.subcategoryId; }
        // The Add form's "Auto (from your rules)" sends autoCategory: never create an uncategorized expense that way.
        if (body.autoCategory === true && !categoryId && requestedType !== 'TRANSFER') {
          return json({ error: 'No merchant rule matches this description. Pick a category.', code: 'NO_RULE_MATCH' }, 400);
        }

        const accountId = body.accountId ? String(body.accountId) : null;
        if (accountId && !await accountOwnedByUser(env, userId, accountId)) return json({ error: 'Payment account not found.' }, 400);

        const transferAccountId = body.transferAccountId ? String(body.transferAccountId) : null;
        if (requestedType === 'TRANSFER') {
          if (!accountId || !transferAccountId) return json({ error: 'Choose both From and To accounts for a transfer.' }, 400);
          if (accountId === transferAccountId) return json({ error: 'From and To accounts must be different.' }, 400);
          if (!await accountOwnedByUser(env, userId, transferAccountId)) return json({ error: 'Destination account not found.' }, 400);
        }

        const rawSplits = Array.isArray(body.split) ? body.split : [];
        const hasSplit = requestedType === 'EXPENSE' && rawSplits.length > 0;
        let type = requestedType;
        let paidByFriendId: string | null = null;
        const normalizedSplits: NormalizedSplit[] = [];

        if (hasSplit) {
          type = 'FRIEND_EXPENSE';
          const validated = await normalizeSplits(env, userId, rawSplits, amount);
          if ('error' in validated) return validated.error;
          normalizedSplits.push(...validated.splits);
          if (body.paidByFriendId) {
            paidByFriendId = String(body.paidByFriendId);
            if (!validated.friendIds.has(paidByFriendId)) return json({ error: 'The friend who paid must be included in this split.' }, 400);
          }
        } else if (body.paidByFriendId) {
          return json({ error: 'A friend payer can only be used on a split expense.' }, 400);
        }

        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const insert = env.DB.prepare(`
          INSERT INTO transactions (
            id, user_id, amount, currency, type, review_status, description, merchant, merchant_raw, merchant_key, occurred_at,
            category_id, subcategory_id, category_source, account_id, transfer_account_id, paid_by_friend_id,
            note, created_at, updated_at
          ) VALUES (?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(
          id, userId, amount, type, rule ? 'PENDING' : 'APPROVED', description,
          merchantRaw ? merchant.name || merchantRaw : null, merchantRaw, merchant.key, body.occurredAt || now,
          categoryId, subcategoryId, rule ? 'rule' : null, paidByFriendId ? null : accountId, requestedType === 'TRANSFER' ? transferAccountId : null,
          paidByFriendId, body.note || null, now, now,
        );
        await env.DB.batch([insert, ...splitInsertStatements(env, id, normalizedSplits)]);
        const created = (await transactionsForUser(env, userId)).find(tx => tx.id === id);
        return json(created, 201);
      }

      if (request.method === 'GET' && path === '/review') {
        return json(await transactionsForUser(env, userId, 'PENDING'));
      }

      if (request.method === 'GET' && path === '/dashboard') {
        return json(await dashboardForUser(env, userId));
      }

      if (request.method === 'GET' && path === '/friends') {
        return json(await friendsForUser(env, userId));
      }

      if (request.method === 'POST' && path === '/friends') {
        const body: any = await request.json().catch(() => ({}));
        const name = String(body.name || '').trim();
        const phone = String(body.phone || '').trim() || null;
        const email = String(body.email || '').trim() || null;
        if (!name) return json({ error: 'Friend name is required.' }, 400);
        const id = crypto.randomUUID();
        await env.DB.prepare(`
          INSERT INTO friends (id, user_id, name, email, phone, avatar_seed)
          VALUES (?, ?, ?, ?, ?, ?)
        `).bind(id, userId, name, email, phone, name).run();
        const friends = await friendsForUser(env, userId);
        return json(friends.find(friend => friend.id === id), 201);
      }

      const friendMatch = path.match(/^\/friends\/([^/]+)$/);
      if (request.method === 'PATCH' && friendMatch) {
        const id = decodeURIComponent(friendMatch[1]);
        const existing = await friendOwnedByUser(env, userId, id);
        if (!existing) return json({ error: 'Friend not found.' }, 404);
        const body: any = await request.json().catch(() => ({}));
        const name = body.name == null ? null : String(body.name).trim();
        const phone = body.phone == null ? null : String(body.phone).trim();
        const email = body.email == null ? null : String(body.email).trim();
        if (name === '') return json({ error: 'Friend name cannot be empty.' }, 400);
        await env.DB.prepare(`
          UPDATE friends SET
            name = COALESCE(?, name),
            phone = CASE WHEN ? IS NULL THEN phone ELSE ? END,
            email = CASE WHEN ? IS NULL THEN email ELSE ? END
          WHERE id = ? AND user_id = ?
        `).bind(name, body.phone == null ? null : 'set', phone || null, body.email == null ? null : 'set', email || null, id, userId).run();
        const friends = await friendsForUser(env, userId);
        return json(friends.find(friend => friend.id === id));
      }

      const categoryMatch = path.match(/^\/review\/([^/]+)\/category$/);
      if (request.method === 'PATCH' && categoryMatch) {
        const id = decodeURIComponent(categoryMatch[1]);
        const transaction = await env.DB.prepare(
          'SELECT id, type, merchant, merchant_raw, merchant_key, description FROM transactions WHERE id = ? AND user_id = ?',
        ).bind(id, userId).first<Row>();
        if (!transaction) return json({ error: 'Transaction not found' }, 404);

        const body: any = await request.json().catch(() => ({}));
        const categoryId = String(body.categoryId || '');
        const subcategoryId = body.subcategoryId ? String(body.subcategoryId) : null;
        if (!categoryId) return json({ error: 'Choose a category' }, 400);

        const validated = await validateReviewCategory(env, userId, categoryId, subcategoryId);
        if ('error' in validated) return validated.error;

        await env.DB.prepare(`
          UPDATE transactions
          SET category_id = ?, subcategory_id = ?, category_source = 'user', updated_at = ?
          WHERE id = ? AND user_id = ?
        `).bind(categoryId, validated.subcategoryId, new Date().toISOString(), id, userId).run();

        // Learn: upsert the merchant rule and tell the UI how many other transactions it could recategorize.
        const rule = await learnFromCategoryChange(env.DB, userId, transaction, categoryId, validated.subcategoryId);
        return json({ ok: true, id, categoryId, subcategoryId: validated.subcategoryId, rule });
      }

      // Delete one of your transactions (a wrong entry, a duplicate, or an email that wasn't really a transaction).
      // Splits and tags go with it (ON DELETE CASCADE). The source email/CSV row is kept as 'ignored' so a later
      // sync does not import it again.
      const deleteMatch = path.match(/^\/transactions\/([^/]+)$/);
      if (deleteMatch && request.method === 'DELETE') {
        const id = decodeURIComponent(deleteMatch[1]);
        const existing = await env.DB.prepare('SELECT id, account_id FROM transactions WHERE id = ? AND user_id = ?').bind(id, userId).first<Row>();
        if (!existing) return json({ error: 'Transaction not found' }, 404);
        await env.DB.batch([
          env.DB.prepare("UPDATE imported_messages SET confidence = 'ignored', transaction_id = NULL WHERE transaction_id = ? AND user_id = ?").bind(id, userId),
          env.DB.prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?').bind(id, userId),
          // An account created only for an email sender ("<SENDER> alerts") is hidden once nothing uses it.
          env.DB.prepare(`UPDATE accounts SET active = 0 WHERE id = ? AND user_id = ? AND type = 'email_import'
            AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.account_id = accounts.id OR t.transfer_account_id = accounts.id)`).bind(existing.account_id ?? null, userId),
        ]);
        return json({ ok: true, id });
      }

      // Remove a category: it is archived, not erased, so past transactions keep it. Merchant rules that would keep
      // filling it in are deleted. Creating a category with the same name later brings it back.
      const categoryRemoveMatch = path.match(/^\/categories\/([^/]+)$/);
      if (categoryRemoveMatch && request.method === 'DELETE') {
        const id = decodeURIComponent(categoryRemoveMatch[1]);
        const category = await env.DB.prepare('SELECT id FROM categories WHERE id = ? AND user_id = ? AND archived = 0').bind(id, userId).first<Row>();
        if (!category) return json({ error: 'Category not found' }, 404);
        await env.DB.batch([
          env.DB.prepare('UPDATE categories SET archived = 1 WHERE id = ? AND user_id = ?').bind(id, userId),
          env.DB.prepare('DELETE FROM merchant_rules WHERE category_id = ? AND user_id = ?').bind(id, userId),
        ]);
        return json({ ok: true, id });
      }

      const approveMatch = path.match(/^\/review\/([^/]+)\/approve$/);
      if (request.method === 'PATCH' && approveMatch) {
        const id = decodeURIComponent(approveMatch[1]);
        const existing = await env.DB.prepare(
          'SELECT id, type, amount, review_status, category_id, subcategory_id, merchant, merchant_raw, merchant_key, description FROM transactions WHERE id = ? AND user_id = ?',
        ).bind(id, userId).first<Row>();
        if (!existing) return json({ error: 'Transaction not found' }, 404);

        const body: any = await request.json().catch(() => ({}));
        const hasCategoryUpdate = Object.prototype.hasOwnProperty.call(body, 'categoryId') || Object.prototype.hasOwnProperty.call(body, 'subcategoryId');

        // Split from Review: an imported or pending expense you paid can be shared with friends as it is approved.
        const splitStatements: D1PreparedStatement[] = [];
        const rawReviewSplits = Array.isArray(body.split) ? body.split : [];
        if (rawReviewSplits.length) {
          if (existing.review_status === 'APPROVED') return json({ error: 'This transaction is already approved.' }, 409);
          if (existing.type !== 'EXPENSE') return json({ error: 'Only expenses can be split with friends.' }, 400);
          if (await env.DB.prepare('SELECT id FROM transaction_splits WHERE transaction_id = ? LIMIT 1').bind(id).first()) {
            return json({ error: 'This expense is already split.' }, 409);
          }
          const validated = await normalizeSplits(env, userId, rawReviewSplits, Number(existing.amount));
          if ('error' in validated) return validated.error;
          splitStatements.push(
            env.DB.prepare(`UPDATE transactions SET type = 'FRIEND_EXPENSE', updated_at = ? WHERE id = ? AND user_id = ? AND type = 'EXPENSE'`)
              .bind(new Date().toISOString(), id, userId),
            ...splitInsertStatements(env, id, validated.splits),
          );
        }

        if (hasCategoryUpdate) {
          const categoryId = body.categoryId ? String(body.categoryId) : '';
          const subcategoryId = body.subcategoryId ? String(body.subcategoryId) : null;
          if (!categoryId) return json({ error: 'Choose a category before approving' }, 400);

          const validated = await validateReviewCategory(env, userId, categoryId, subcategoryId);
          if ('error' in validated) return validated.error;

          // Approving with a different category is also a correction: learn a rule from it. Approving the
          // category that is already there (e.g. one pre-filled by a rule) only approves.
          const changed = existing.category_id !== categoryId || (existing.subcategory_id || null) !== validated.subcategoryId;
          await env.DB.batch([env.DB.prepare(`
            UPDATE transactions
            SET review_status = 'APPROVED', category_id = ?, subcategory_id = ?,
              category_source = CASE WHEN ? THEN 'user' ELSE category_source END, updated_at = ?
            WHERE id = ? AND user_id = ?
          `).bind(categoryId, validated.subcategoryId, changed ? 1 : 0, new Date().toISOString(), id, userId), ...splitStatements]);
          const rule = changed ? await learnFromCategoryChange(env.DB, userId, existing, categoryId, validated.subcategoryId) : null;
          return json({ ok: true, id, reviewStatus: 'APPROVED', categoryId, subcategoryId: validated.subcategoryId, rule });
        }

        if (existing.review_status !== 'APPROVED') {
          await env.DB.batch([env.DB.prepare(`
            UPDATE transactions SET review_status = 'APPROVED', updated_at = ?
            WHERE id = ? AND user_id = ?
          `).bind(new Date().toISOString(), id, userId), ...splitStatements]);
        }
        return json({ ok: true, id, reviewStatus: 'APPROVED', categoryId: existing.category_id || null, subcategoryId: existing.subcategory_id || null });
      }

      if (path === '/settings/monthly-spending-limit') {
        if (request.method === 'GET') {
          return json({ monthlySpendingLimit: await getLimit(env, userId) });
        }
        if (request.method === 'PATCH') {
          const body: any = await request.json().catch(() => ({}));
          const limit = Number(body.monthlySpendingLimit);
          if (!Number.isFinite(limit) || limit <= 0 || limit > 1000000000) {
            return json({ error: 'Enter a valid monthly spending limit.' }, 400);
          }
          await env.DB.prepare(`
            INSERT INTO user_settings (user_id, monthly_spending_limit, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(user_id)
            DO UPDATE SET monthly_spending_limit = excluded.monthly_spending_limit,
              updated_at = excluded.updated_at
          `).bind(userId, limit, new Date().toISOString()).run();
          return json({ monthlySpendingLimit: limit });
        }
        return json({ error: 'Method not allowed' }, 405);
      }

      return app.fetch(request, env);
    } catch (error) {
      console.error('ExpensePilot app route failed', error);
      return json({ error: error instanceof Error ? error.message : 'Unexpected error' }, 500);
    }
  },
};
