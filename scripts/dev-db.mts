/**
 * A throwaway local Postgres for trying accounts without Neon: an in-memory PGlite with every migration applied,
 * served on the Postgres wire protocol. Data is lost when it stops.
 *
 *   npx tsx scripts/dev-db.mts            # then, in .env.local:
 *   DATABASE_URL=postgresql://postgres@127.0.0.1:54329/postgres
 *   DATABASE_POOL_MAX=1                   # PGlite is a single session: one pooled connection keeps transactions apart
 */
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { applyMigrations, loadMigrations } from '../src/lib/server/migrate';
import { dbFromPglite } from '../src/lib/server/testing/pglite';

const port = Number(process.env.DEV_DB_PORT) || 54329;
const pglite = await PGlite.create();
const applied = await applyMigrations(dbFromPglite(pglite), await loadMigrations());
const server = new PGLiteSocketServer({ db: pglite, port, host: '127.0.0.1', maxConnections: 8 });
await server.start();
console.log(`[dev-db] Applied ${applied.join(', ')}; listening on postgresql://postgres@127.0.0.1:${port}/postgres`);

const stop = async () => {
  await server.stop();
  await pglite.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
