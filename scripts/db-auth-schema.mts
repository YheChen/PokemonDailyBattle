/**
 * Prints the SQL that Better Auth still needs on top of db/migrations, computed by Better Auth itself
 * against an in-memory Postgres (PGlite). Run it after upgrading `better-auth` and save any output as the
 * next migration file. Needs no database and no secrets.
 *
 *   npx tsx scripts/db-auth-schema.mts
 */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';
import { getMigrations } from 'better-auth/db/migration';
import { authOptions } from '../src/lib/server/auth';
import { applyMigrations, loadMigrations } from '../src/lib/server/migrate';
import { dbFromPglite } from '../src/lib/server/testing/pglite';

const PORT = 54_391;

const pglite = await PGlite.create();
await applyMigrations(dbFromPglite(pglite), await loadMigrations());
const server = new PGLiteSocketServer({ db: pglite, port: PORT, host: '127.0.0.1', maxConnections: 4 });
await server.start();
const pool = new pg.Pool({ connectionString: `postgresql://postgres@127.0.0.1:${PORT}/postgres`, max: 1 });

try {
  const env = { BETTER_AUTH_SECRET: 'schema-script-placeholder-secret-0123456789', NODE_ENV: 'development' };
  const { toBeCreated, toBeAdded, toBeAddedIndexes, compileMigrations } = await getMigrations(authOptions(pool, env));
  if (!toBeCreated.length && !toBeAdded.length && !toBeAddedIndexes.length) {
    console.error('Better Auth schema is up to date with db/migrations.');
  } else {
    process.exitCode = 1;
    process.stdout.write(`${(await compileMigrations()).trim()}\n`);
  }
} finally {
  await pool.end();
  await server.stop();
  await pglite.close();
}
