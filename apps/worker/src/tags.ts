// Free-form transaction tags (#goa-trip, #work). Tags are separate from categories; a transaction can have several.
//
// - Names are normalized on the server (normalizeTag); the web app applies the same rules while typing.
// - Every query is scoped by user_id: tags belong to one user and can only be linked to that user's transactions.
// - Unused tags: when a transaction's tags are replaced, tags left with no transactions are deleted in the same
//   batch, and GET /tags only lists tags in use, so autocomplete never offers a tag that matches nothing.
type Row = Record<string, any>;

export const MAX_TAG_LENGTH = 32;
export const MAX_TAGS_PER_TRANSACTION = 10;

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

/** "  #Goa Trip! " → "goa-trip". Returns '' when nothing usable is left. */
export function normalizeTag(value: unknown) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_TAG_LENGTH)
    .replace(/-+$/, '');
}

/** Validates a request's `tags` field: normalized, deduped, at most MAX_TAGS_PER_TRANSACTION. */
export function parseTags(input: unknown): { tags: string[] } | { error: string } {
  if (input == null) return { tags: [] };
  if (!Array.isArray(input) || input.some(item => typeof item !== 'string')) return { error: 'Tags must be a list of text values.' };
  const tags = [...new Set(input.map(normalizeTag).filter(Boolean))];
  if (tags.length > MAX_TAGS_PER_TRANSACTION) return { error: `A transaction can have at most ${MAX_TAGS_PER_TRANSACTION} tags.` };
  return { tags };
}

/**
 * Statements that link `tags` to a transaction the caller has already verified belongs to `userId`.
 * With `replace`, existing links are removed first and tags left unused are cleaned up. Run them in one batch.
 */
export function tagStatements(db: D1Database, userId: string, transactionId: string, tags: string[], replace = false) {
  const now = new Date().toISOString();
  const statements: D1PreparedStatement[] = [];
  if (replace) statements.push(db.prepare('DELETE FROM transaction_tags WHERE transaction_id = ?').bind(transactionId));
  for (const name of tags) {
    statements.push(db.prepare(`
      INSERT INTO tags (id, user_id, name, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, name) DO NOTHING
    `).bind(crypto.randomUUID(), userId, name, now));
    statements.push(db.prepare(`
      INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id)
      SELECT ?, id FROM tags WHERE user_id = ? AND name = ?
    `).bind(transactionId, userId, name));
  }
  if (replace) statements.push(db.prepare(`
    DELETE FROM tags
    WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM transaction_tags tt WHERE tt.tag_id = tags.id)
  `).bind(userId));
  return statements;
}

/** Tag names per transaction for one user, sorted by name. */
export async function tagsByTransaction(db: D1Database, userId: string) {
  const rows = (await db.prepare(`
    SELECT tt.transaction_id, g.name
    FROM transaction_tags tt
    JOIN tags g ON g.id = tt.tag_id
    WHERE g.user_id = ?
    ORDER BY g.name
  `).bind(userId).all<Row>()).results;
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.transaction_id) || [];
    list.push(row.name);
    map.set(row.transaction_id, list);
  }
  return map;
}

/** Tags in use, most used first, for autocomplete and the Transactions tag filter. */
export async function listTags(db: D1Database, userId: string) {
  const rows = (await db.prepare(`
    SELECT g.name, COUNT(t.id) AS count
    FROM tags g
    JOIN transaction_tags tt ON tt.tag_id = g.id
    JOIN transactions t ON t.id = tt.transaction_id AND t.user_id = g.user_id
    WHERE g.user_id = ?
    GROUP BY g.id
    ORDER BY count DESC, g.name
  `).bind(userId).all<Row>()).results;
  return rows.map(row => ({ name: String(row.name), count: Number(row.count) }));
}

/** Approved spending per tag (your share of split expenses), biggest first. */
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
  return rows.map(row => ({ name: String(row.name), count: Number(row.count), spent: Number(row.spent || 0) }));
}

const transactionTagsPath = /^\/transactions\/([^/]+)\/tags$/;
export function isTagsPath(path: string) {
  return path === '/tags' || transactionTagsPath.test(path);
}

/** GET /tags and PUT /transactions/:id/tags (replace the transaction's tags). The caller has authenticated `userId`. */
export async function tagsRequest(request: Request, db: D1Database, userId: string): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === '/tags') {
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    return json(await listTags(db, userId));
  }
  const match = path.match(transactionTagsPath)!;
  if (request.method !== 'PUT') return json({ error: 'Method not allowed' }, 405);
  const id = decodeURIComponent(match[1]);
  const transaction = await db.prepare('SELECT id FROM transactions WHERE id = ? AND user_id = ?').bind(id, userId).first<Row>();
  if (!transaction) return json({ error: 'Transaction not found' }, 404);
  const body: any = await request.json().catch(() => ({}));
  if (!Array.isArray(body?.tags)) return json({ error: 'Send tags as a list, e.g. {"tags":["goa-trip"]}.' }, 400);
  const parsed = parseTags(body.tags);
  if ('error' in parsed) return json({ error: parsed.error }, 400);
  await db.batch(tagStatements(db, userId, id, parsed.tags, true));
  return json({ ok: true, id, tags: [...parsed.tags].sort() });
}
