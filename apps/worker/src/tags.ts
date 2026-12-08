// Tags: free-form, user-scoped labels on transactions (e.g. #goa-trip). Tables come from migrations/0013_tags.sql.
//
// Routes (all require a session; every query is scoped to the signed-in user):
//   GET    /tags                       -> { tags: [{ id, name, count }], assignments: { [transactionId]: string[] } }
//   POST   /tags            { name }   -> creates (or returns) a tag
//   DELETE /tags/:id                   -> deletes a tag and removes it from every transaction
//   PUT    /transactions/:id/tags { tags: string[] } -> replaces the tags of one transaction
//   GET    /tags/summary?tag=goa-trip  -> spending summary for one tag (dashboard filter)
type Row = Record<string, any>;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export const MAX_TAG_LENGTH = 32;
export const MAX_TAGS_PER_TRANSACTION = 10;
export const MAX_TAGS_PER_USER = 300;

const round2 = (value: unknown) => Math.round((Number(value) || 0) * 100) / 100;

/** "#Goa Trip" -> "goa-trip". Returns '' when nothing usable is left. */
export function normalizeTagName(raw: unknown) {
  return String(raw ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^\p{L}\p{N}-]+/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_TAG_LENGTH)
    .replace(/-+$/g, '');
}

/** Validates a list of tag names from a request body. Duplicates (after normalization) are merged. */
export function parseTagList(input: unknown): { tags: string[] } | { error: string } {
  if (input == null) return { tags: [] };
  if (!Array.isArray(input)) return { error: 'Tags must be a list.' };
  if (input.length > MAX_TAGS_PER_TRANSACTION * 3) return { error: `A transaction can have at most ${MAX_TAGS_PER_TRANSACTION} tags.` };
  const tags: string[] = [];
  for (const value of input) {
    if (typeof value !== 'string') return { error: 'Each tag must be text.' };
    const name = normalizeTagName(value);
    if (!name) return { error: `"${value.slice(0, 40)}" is not a valid tag. Use letters, numbers and dashes.` };
    if (!tags.includes(name)) tags.push(name);
  }
  if (tags.length > MAX_TAGS_PER_TRANSACTION) return { error: `A transaction can have at most ${MAX_TAGS_PER_TRANSACTION} tags.` };
  return { tags };
}

export async function listTags(db: D1Database, userId: string) {
  const [tags, links] = await Promise.all([
    db.prepare(`
      SELECT tg.id, tg.name, COUNT(tt.transaction_id) AS count
      FROM tags tg LEFT JOIN transaction_tags tt ON tt.tag_id = tg.id AND tt.user_id = tg.user_id
      WHERE tg.user_id = ? GROUP BY tg.id ORDER BY tg.name
    `).bind(userId).all<Row>(),
    db.prepare(`
      SELECT tt.transaction_id AS transactionId, tg.name
      FROM transaction_tags tt JOIN tags tg ON tg.id = tt.tag_id AND tg.user_id = tt.user_id
      WHERE tt.user_id = ? ORDER BY tg.name
    `).bind(userId).all<Row>(),
  ]);
  const assignments: Record<string, string[]> = {};
  for (const link of links.results) (assignments[link.transactionId] ||= []).push(String(link.name));
  return { tags: tags.results.map(t => ({ id: String(t.id), name: String(t.name), count: Number(t.count) || 0 })), assignments };
}

/** Ids of the named tags that already exist for this user. Names must already be normalized. */
async function existingTagIds(db: D1Database, userId: string, names: string[]) {
  if (!names.length) return new Map<string, string>();
  const existing = (await db.prepare(`SELECT id, name FROM tags WHERE user_id = ? AND name IN (${names.map(() => '?').join(',')})`)
    .bind(userId, ...names).all<Row>()).results;
  return new Map(existing.map(row => [String(row.name), String(row.id)]));
}

class TagLimitError extends Error {
  constructor() { super(`You can have at most ${MAX_TAGS_PER_USER} tags. Delete some unused tags first.`); }
}

/**
 * Replaces the tags of a transaction the user owns. Returns null when the transaction is not theirs.
 *
 * The limit check and the tag inserts run in one D1 batch, which is atomic. Each new tag is inserted only while the
 * user is below MAX_TAGS_PER_USER, so concurrent requests cannot both pass a stale count. A tag refused by the limit
 * leaves a link pointing at a tag that does not exist, which breaks the foreign key and rolls back the whole batch,
 * including the removal of the old tags.
 */
export async function setTransactionTags(db: D1Database, userId: string, transactionId: string, names: string[]) {
  const tx = await db.prepare('SELECT id FROM transactions WHERE id = ? AND user_id = ?').bind(transactionId, userId).first<Row>();
  if (!tx) return null;
  const ids = await existingTagIds(db, userId, names);
  const missing = names.filter(name => !ids.has(name));
  const created = new Map(missing.map(name => [name, crypto.randomUUID()]));
  const now = new Date().toISOString();
  try {
    await db.batch([
      db.prepare('DELETE FROM transaction_tags WHERE transaction_id = ? AND user_id = ?').bind(transactionId, userId),
      ...missing.map(name => db.prepare(`
        INSERT INTO tags (id, user_id, name, created_at)
        SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM tags WHERE user_id = ?) < ?
      `).bind(created.get(name), userId, name, now, userId, MAX_TAGS_PER_USER)),
      ...names.map(name => db.prepare('INSERT INTO transaction_tags (transaction_id, tag_id, user_id, created_at) VALUES (?, ?, ?, ?)')
        .bind(transactionId, ids.get(name) ?? created.get(name), userId, now)),
    ]);
  } catch (error) {
    if (missing.length) {
      const total = await db.prepare('SELECT COUNT(*) AS n FROM tags WHERE user_id = ?').bind(userId).first<Row>();
      if (Number(total?.n || 0) >= MAX_TAGS_PER_USER) throw new TagLimitError();
    }
    throw error;
  }
  return names.slice().sort();
}

/** Spending summary for the transactions carrying one tag (approved only; the user's share of split expenses). */
/** Approved spending per tag for the Home card (your share of split expenses), biggest first. */
export async function topTagSpend(db: D1Database, userId: string, limit = 5) {
  const rows = (await db.prepare(`
    SELECT g.name, COUNT(t.id) AS count,
      SUM(CASE WHEN t.type = 'FRIEND_EXPENSE'
        THEN COALESCE((SELECT SUM(s.amount) FROM transaction_splits s WHERE s.transaction_id = t.id AND s.is_user = 1), t.amount)
        ELSE t.amount END) AS spent
    FROM tags g
    JOIN transaction_tags tt ON tt.tag_id = g.id
    JOIN transactions t ON t.id = tt.transaction_id AND t.user_id = g.user_id
    WHERE g.user_id = ? AND t.review_status = 'APPROVED' AND t.type IN ('EXPENSE','FRIEND_EXPENSE')
    GROUP BY g.id
    ORDER BY spent DESC, g.name
    LIMIT ?
  `).bind(userId, limit).all<Row>()).results;
  return rows.map(row => ({ name: String(row.name), count: Number(row.count), spent: round2(row.spent) }));
}

export async function tagSummary(db: D1Database, userId: string, name: string) {
  const tag = await db.prepare('SELECT id, name FROM tags WHERE user_id = ? AND name = ?').bind(userId, name).first<Row>();
  if (!tag) return null;
  const rows = (await db.prepare(`
    SELECT t.id, t.type, t.review_status AS status, t.amount, t.category_id AS categoryId, c.name AS categoryName, c.icon AS categoryIcon,
      (SELECT ts.amount FROM transaction_splits ts WHERE ts.transaction_id = t.id AND ts.is_user = 1 LIMIT 1) AS myShare
    FROM transaction_tags tt
    JOIN transactions t ON t.id = tt.transaction_id AND t.user_id = tt.user_id
    LEFT JOIN categories c ON c.id = t.category_id
    WHERE tt.user_id = ? AND tt.tag_id = ?
  `).bind(userId, tag.id).all<Row>()).results;
  let expenses = 0, income = 0, investments = 0, pending = 0;
  const byCategory = new Map<string, { categoryId: string | null; name: string; icon: string | null; amount: number }>();
  for (const row of rows) {
    if (row.status !== 'APPROVED') { pending++; continue; }
    const spent = row.type === 'EXPENSE' ? Number(row.amount) : row.type === 'FRIEND_EXPENSE' ? Number(row.myShare ?? row.amount) : 0;
    if (row.type === 'INCOME') income += Number(row.amount);
    if (row.type === 'INVESTMENT') investments += Number(row.amount);
    if (spent > 0) {
      expenses += spent;
      const key = row.categoryId || '';
      const entry = byCategory.get(key) || { categoryId: row.categoryId || null, name: row.categoryName || 'Uncategorized', icon: row.categoryIcon || null, amount: 0 };
      entry.amount += spent;
      byCategory.set(key, entry);
    }
  }
  return {
    tag: String(tag.name), count: rows.length, pending,
    expenses: round2(expenses), income: round2(income), investments: round2(investments),
    byCategory: [...byCategory.values()].map(c => ({ ...c, amount: round2(c.amount) })).sort((a, b) => b.amount - a.amount),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Routing

const tagIdPath = /^\/tags\/([^/]+)$/;
const transactionTagsPath = /^\/transactions\/([^/]+)\/tags$/;

export const isTagsPath = (path: string) => path === '/tags' || path === '/tags/summary' || tagIdPath.test(path) || transactionTagsPath.test(path);

export async function tagsRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();
  try {
    if (path === '/tags' && method === 'GET') return json(await listTags(db, userId));

    if (path === '/tags/summary' && method === 'GET') {
      const name = normalizeTagName(url.searchParams.get('tag'));
      if (!name) return json({ error: 'Choose a tag.' }, 400);
      const summary = await tagSummary(db, userId, name);
      return summary ? json(summary) : json({ error: 'Tag not found.' }, 404);
    }

    if (path === '/tags' && method === 'POST') {
      const body: any = await request.json().catch(() => ({}));
      const name = normalizeTagName(body?.name);
      if (!name) return json({ error: 'Enter a tag name using letters, numbers or dashes.' }, 400);
      // One statement: the limit check and the insert are atomic. An existing name keeps its id.
      await db.prepare(`
        INSERT INTO tags (id, user_id, name, created_at)
        SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM tags WHERE user_id = ?) < ?
        ON CONFLICT(user_id, name) DO NOTHING
      `).bind(crypto.randomUUID(), userId, name, new Date().toISOString(), userId, MAX_TAGS_PER_USER).run();
      const tag = await db.prepare('SELECT id FROM tags WHERE user_id = ? AND name = ?').bind(userId, name).first<Row>();
      if (!tag) throw new TagLimitError();
      return json({ id: String(tag.id), name }, 201);
    }

    const tagMatch = path.match(tagIdPath);
    if (tagMatch && path !== '/tags/summary' && method === 'DELETE') {
      const id = decodeURIComponent(tagMatch[1]);
      const tag = await db.prepare('SELECT id FROM tags WHERE id = ? AND user_id = ?').bind(id, userId).first<Row>();
      if (!tag) return json({ error: 'Tag not found.' }, 404);
      await db.batch([
        db.prepare('DELETE FROM transaction_tags WHERE tag_id = ? AND user_id = ?').bind(id, userId),
        db.prepare('DELETE FROM tags WHERE id = ? AND user_id = ?').bind(id, userId),
      ]);
      return json({ ok: true });
    }

    const txMatch = path.match(transactionTagsPath);
    if (txMatch && method === 'PUT') {
      const body: any = await request.json().catch(() => null);
      const parsed = parseTagList(body?.tags);
      if ('error' in parsed) return json({ error: parsed.error }, 400);
      const tags = await setTransactionTags(db, userId, decodeURIComponent(txMatch[1]), parsed.tags);
      if (!tags) return json({ error: 'Transaction not found.' }, 404);
      return json({ transactionId: decodeURIComponent(txMatch[1]), tags });
    }

    return json({ error: 'Method not allowed' }, 405);
  } catch (error) {
    if (error instanceof TagLimitError) return json({ error: error.message }, 400);
    throw error;
  }
}
