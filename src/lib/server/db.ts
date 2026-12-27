/**
 * Postgres access for route handlers, scripts and tests.
 *
 * One small interface (`Db`) so the same queries run against Neon in production (a node-postgres pool) and
 * against PGlite in the test suite. Nothing here runs at import time: the pool is created on first use, and
 * `getDb()` returns null when no database is configured (signed-out play and the build never need one).
 */
import type { Pool, PoolClient } from 'pg';

export interface QueryResult<R> {
  rows: R[];
  rowCount: number;
}

export interface Queryable {
  /** One parameterized statement. */
  query<R = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<QueryResult<R>>;
  /** Several statements without parameters (migrations). */
  exec(sql: string): Promise<void>;
}

export interface Db extends Queryable {
  /** Runs `fn` in a transaction: committed when it resolves, rolled back when it throws. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

/** The connection string: Neon's Vercel integration sets DATABASE_URL (POSTGRES_URL on older setups). */
export function databaseUrl(env: Record<string, string | undefined> = process.env): string | null {
  return env.DATABASE_URL || env.POSTGRES_URL || null;
}

function wrapPgClient(client: Pool | PoolClient): Queryable {
  return {
    async query<R>(text: string, params: readonly unknown[] = []) {
      const res = await client.query(text, params as unknown[]);
      return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
    },
    async exec(sql: string) {
      await client.query(sql);
    },
  };
}

/** A `Db` over a node-postgres pool. */
export function dbFromPool(pool: Pool): Db {
  const base = wrapPgClient(pool);
  return {
    ...base,
    async transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(wrapPgClient(client));
        await client.query('COMMIT');
        return out;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
  };
}

interface DbState {
  pool: Pool;
  db: Db;
}

let state: Promise<DbState> | null = null;

async function createState(url: string): Promise<DbState> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({
    connectionString: url,
    // Serverless instances serve a handful of concurrent requests; Neon's pooler does the real pooling.
    max: Number(process.env.DATABASE_POOL_MAX) || 5,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
  });
  pool.on('error', (err) => console.error('[db] idle client error', err));
  if (process.env.VERCEL) {
    // Lets Fluid compute close idle clients before the instance is suspended.
    const { attachDatabasePool } = await import('@vercel/functions');
    attachDatabasePool(pool);
  }
  return { pool, db: dbFromPool(pool) };
}

/** The shared pool (null when DATABASE_URL is not set). */
export async function getPool(): Promise<Pool | null> {
  const url = databaseUrl();
  if (!url) return null;
  if (!state) state = createState(url);
  return (await state).pool;
}

/** The shared database (null when DATABASE_URL is not set). */
export async function getDb(): Promise<Db | null> {
  const url = databaseUrl();
  if (!url) return null;
  if (!state) state = createState(url);
  return (await state).db;
}
