import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { cleanupAgentData } from './agent';

// Runs the real migrations on an in-memory SQLite database with foreign keys enforced (as D1 does),
// through a minimal D1-shaped adapter, to prove the retention job cannot violate agent_audit's references.
const { DatabaseSync } = await import('node:sqlite');
const migrationsDir = join(__dirname, '..', 'migrations');

function d1(db: InstanceType<typeof DatabaseSync>) {
  const statement = (sql: string, params: unknown[] = []) => ({
    sql, params,
    bind(...values: unknown[]) { return statement(sql, values); },
    async first() { return db.prepare(sql).get(...(params as any[])) ?? null; },
    async all() { return { results: db.prepare(sql).all(...(params as any[])) }; },
    async run() { const r = db.prepare(sql).run(...(params as any[])); return { meta: { changes: Number(r.changes) } }; },
  });
  return {
    prepare: (sql: string) => statement(sql),
    async batch(statements: ReturnType<typeof statement>[]) {
      db.exec('BEGIN');
      try {
        const results = statements.map(s => ({ meta: { changes: Number(db.prepare(s.sql).run(...(s.params as any[])).changes) } }));
        db.exec('COMMIT');
        return results;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  } as unknown as D1Database;
}

const now = new Date('2026-11-30T12:00:00.000Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const HOUR = 3600000, DAY = 24 * HOUR;

describe('agent retention cleanup (real migrations, foreign keys on)', () => {
  let sqlite: InstanceType<typeof DatabaseSync>;
  beforeEach(() => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec('PRAGMA foreign_keys = ON');
    for (const file of readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort()) sqlite.exec(readFileSync(join(migrationsDir, file), 'utf8'));
    sqlite.exec("INSERT INTO users (id,name,email) VALUES ('u1','User','u1@example.com')");
    const draft = sqlite.prepare('INSERT INTO agent_drafts (id,user_id,amount,description,created_at) VALUES (?,?,?,?,?)');
    const audit = sqlite.prepare('INSERT INTO agent_audit (id,user_id,draft_id,action,created_at) VALUES (?,?,?,?,?)');
    draft.run('old-draft', 'u1', 10, 'Old', ago(2 * DAY));
    audit.run('a-old-proposed', 'u1', 'old-draft', 'proposed', ago(2 * DAY));
    draft.run('fresh-draft', 'u1', 20, 'Fresh', ago(2 * HOUR));
    audit.run('a-fresh-proposed', 'u1', 'fresh-draft', 'proposed', ago(2 * HOUR));
    audit.run('a-ancient', 'u1', 'gone-draft', 'confirmed', ago(91 * DAY));
    audit.run('a-89d', 'u1', 'gone-draft-2', 'confirmed', ago(89 * DAY));
  });

  it('deletes drafts older than 1 day and audit rows older than 90 days, even when audit rows reference the draft', async () => {
    expect(await cleanupAgentData(d1(sqlite), now)).toEqual({ auditDeleted: 1, draftsDeleted: 1 });
    expect(sqlite.prepare('SELECT id FROM agent_drafts ORDER BY id').all().map((r: any) => r.id)).toEqual(['fresh-draft']);
    expect(sqlite.prepare('SELECT id FROM agent_audit ORDER BY id').all().map((r: any) => r.id)).toEqual(['a-89d', 'a-fresh-proposed', 'a-old-proposed']);
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('is idempotent', async () => {
    await cleanupAgentData(d1(sqlite), now);
    expect(await cleanupAgentData(d1(sqlite), now)).toEqual({ auditDeleted: 0, draftsDeleted: 0 });
  });

  it('does not touch transactions created from confirmed drafts', async () => {
    sqlite.exec(`INSERT INTO transactions (id,user_id,amount,currency,type,review_status,description,occurred_at,created_at,updated_at)
      VALUES ('old-draft','u1',10,'INR','EXPENSE','APPROVED','Old','${ago(2 * DAY)}','${ago(2 * DAY)}','${ago(2 * DAY)}')`);
    await cleanupAgentData(d1(sqlite), now);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM transactions WHERE id = 'old-draft'").get()).toEqual({ n: 1 });
  });
});
