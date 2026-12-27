/**
 * Schema migrations: plain SQL files in `db/migrations`, applied in file-name order, each in its own
 * transaction, recorded in `schema_migrations`. Used by `scripts/db-migrate.mts` (deploys) and the tests.
 */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Db } from './db';

export interface Migration {
  name: string;
  sql: string;
}

/** Arbitrary constant: serializes concurrent migration runs (two deployments building at once). */
const MIGRATION_LOCK_KEY = 74_2031_0001;

export const MIGRATIONS_DIR = path.join(process.cwd(), 'db', 'migrations');

export async function loadMigrations(dir: string = MIGRATIONS_DIR): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  return Promise.all(files.map(async (name) => ({ name, sql: await readFile(path.join(dir, name), 'utf8') })));
}

/** Applies every migration not yet recorded; returns the names applied by this run. */
export async function applyMigrations(db: Db, migrations: Migration[]): Promise<string[]> {
  await db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  );
  const applied: string[] = [];
  for (const m of migrations) {
    const done = await db.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
      const seen = await tx.query('SELECT 1 FROM schema_migrations WHERE name = $1', [m.name]);
      if (seen.rows.length) return false;
      await tx.exec(m.sql);
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [m.name]);
      return true;
    });
    if (done) applied.push(m.name);
  }
  return applied;
}
