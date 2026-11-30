// Test-only helper: an in-memory SQLite database with all real migrations applied and foreign keys enforced
// (as D1 does), exposed through a minimal D1-shaped adapter. Not imported by the Worker.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const { DatabaseSync } = await import('node:sqlite');
export type Sqlite = InstanceType<typeof DatabaseSync>;
const migrationsDir = join(__dirname, '..', 'migrations');

export function migratedSqlite(): Sqlite {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  for (const file of readdirSync(migrationsDir).filter(f => f.endsWith('.sql')).sort()) sqlite.exec(readFileSync(join(migrationsDir, file), 'utf8'));
  return sqlite;
}

export function d1(db: Sqlite) {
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
