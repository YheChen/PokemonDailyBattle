/**
 * An in-process Postgres (PGlite) behind the same `Db` interface as production, with every migration applied.
 * Test-only: imported by vitest suites and the local dev database script, never by the app.
 */
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type { Db, Queryable } from '../db';
import { applyMigrations, loadMigrations } from '../migrate';

function wrap(client: PGlite | Transaction): Queryable {
  return {
    async query<R>(text: string, params: readonly unknown[] = []) {
      const res = await client.query<R>(text, params as unknown[]);
      return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
    },
    async exec(sql: string) {
      await client.exec(sql);
    },
  };
}

export function dbFromPglite(pg: PGlite): Db {
  return {
    ...wrap(pg),
    transaction: <T>(fn: (tx: Queryable) => Promise<T>) => pg.transaction((tx) => fn(wrap(tx))),
  };
}

export interface TestDb extends Db {
  pglite: PGlite;
  close(): Promise<void>;
}

/** A fresh, fully migrated database. */
export async function createTestDb(): Promise<TestDb> {
  const pglite = await PGlite.create();
  const db = dbFromPglite(pglite);
  await applyMigrations(db, await loadMigrations());
  return { ...db, pglite, close: () => pglite.close() };
}

/** Inserts a Better Auth user row (what a social sign-in creates) and returns its id. */
export async function insertTestUser(db: Queryable, id: string, name = `User ${id}`): Promise<string> {
  await db.query(
    'INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())',
    [id, name, `${id}@example.test`],
  );
  return id;
}
