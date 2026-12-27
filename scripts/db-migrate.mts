/**
 * Applies db/migrations to the database in DATABASE_URL (or POSTGRES_URL). Runs before `next build` on Vercel
 * (`npm run vercel-build`); without a database URL it does nothing, and the game runs without accounts.
 *
 *   npx tsx scripts/db-migrate.mts
 */
import pg from 'pg';
import { databaseUrl, dbFromPool } from '../src/lib/server/db';
import { applyMigrations, loadMigrations } from '../src/lib/server/migrate';

const url = databaseUrl();
if (!url) {
  console.log('[db-migrate] No DATABASE_URL or POSTGRES_URL: skipping (accounts stay off).');
} else {
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    const applied = await applyMigrations(dbFromPool(pool), await loadMigrations());
    console.log(applied.length ? `[db-migrate] Applied ${applied.join(', ')}.` : '[db-migrate] Schema is up to date.');
  } finally {
    await pool.end();
  }
}
