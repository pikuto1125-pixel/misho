// Cloudflare D1 の最小 interface（prepare → bind → run/first/all）を、Node 標準の SQLite で再現する。
// 本番と同じ migrations/*.sql を順に適用するので、スキーマの食い違いもここで見つかる。
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const DIR = new URL('../../migrations/', import.meta.url);
export const MIGRATIONS = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();

export function applyMigrations(db, files = MIGRATIONS) {
  for (const file of files) db.exec(readFileSync(new URL(file, DIR), 'utf8'));
}

export function makeD1({ migrations = MIGRATIONS } = {}) {
  const db = new DatabaseSync(':memory:');
  applyMigrations(db, migrations);
  const d1 = {
    prepare(sql) {
      return {
        params: [],
        bind(...args) {
          this.params = args;
          return this;
        },
        async run() {
          const r = db.prepare(sql).run(...this.params);
          return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid ?? 0) } };
        },
        async first(col) {
          const row = db.prepare(sql).get(...this.params);
          if (row == null) return null;
          return col == null ? row : row[col];
        },
        async all() {
          return { results: db.prepare(sql).all(...this.params) };
        },
      };
    },
  };
  return { db, d1 };
}
