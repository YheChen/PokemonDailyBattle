/**
 * Page-side access to the engine. One module worker per page, created on first use and kept for the
 * page's lifetime so the simulator and its data load once (team generation and every battle share it).
 * When workers are unavailable, or the worker fails to boot, the same API runs on the main thread.
 */
import { connect, local, RpcDisconnectedError, type Remote } from './rpc';
import { ENGINE_METHODS, type EngineApi } from './types';

export type Engine = Remote<EngineApi>;
export type EngineMode = 'worker' | 'main-thread';

/** How long the worker may take to answer its first ping before the page gives up on it. */
const BOOT_TIMEOUT_MS = 20_000;

interface Booted {
  engine: Engine;
  mode: EngineMode;
}

let booting: Promise<Booted> | null = null;
let bootedMode: EngineMode | null = null;
let generation = 0;

/** The shared engine (boots it on first call). */
export function getEngine(): Promise<Engine> {
  if (!booting) {
    const mine = boot(++generation);
    booting = mine;
    mine.then(
      (b) => {
        if (booting === mine) bootedMode = b.mode;
      },
      () => {
        if (booting === mine) booting = null;
      },
    );
  }
  return booting.then((b) => b.engine);
}

/** Where the engine runs, once booted (`null` before the first `getEngine()` resolves). */
export function getEngineMode(): EngineMode | null {
  return bootedMode;
}

async function boot(gen: number): Promise<Booted> {
  const worker = spawnWorker();
  if (worker) {
    try {
      return { engine: await connectWorker(worker, gen), mode: 'worker' };
    } catch (err) {
      console.warn('[engine] the engine worker could not start; running the engine on the main thread', err);
      worker.terminate();
    }
  }
  const { createEngineApi } = await import('./api');
  return { engine: local(createEngineApi(), ENGINE_METHODS), mode: 'main-thread' };
}

function spawnWorker(): Worker | null {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./engine.worker.ts', import.meta.url), { type: 'module', name: 'battle-engine' });
  } catch (err) {
    console.warn('[engine] module workers are not available', err);
    return null;
  }
}

function connectWorker(worker: Worker, gen: number): Promise<Engine> {
  const conn = connect<EngineApi>(worker, ENGINE_METHODS);
  // A worker that cannot load (no module worker support, script error, CSP) or dies later reports an
  // `error` event: fail every waiting call instead of leaving it pending forever, and let the next
  // `getEngine()` boot a fresh engine. Battles in the dead worker are gone; their saves are not.
  const lost = (reason: string) => {
    conn.fail(new RpcDisconnectedError(`The battle engine stopped (${reason}). Reload the page to continue from your last save.`));
    worker.terminate();
    // Before the first ping, boot() is still resolving to the shared main-thread fallback.
    if (generation === gen && bootedMode === 'worker') {
      booting = null;
      bootedMode = null;
    }
  };
  worker.addEventListener('error', (event) => lost(event.message || 'worker error'));
  worker.addEventListener('messageerror', () => lost('unreadable message'));

  return new Promise<Engine>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer within ${BOOT_TIMEOUT_MS} ms`)), BOOT_TIMEOUT_MS);
    conn.remote.ping().then(
      () => {
        clearTimeout(timer);
        resolve(conn.remote);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}
