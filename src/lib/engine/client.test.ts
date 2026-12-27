import { afterEach, expect, it, vi } from 'vitest';
import { getEngine, getEngineMode } from './client';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('keeps the shared main-thread engine when the worker script fails during startup', async () => {
  class BrokenWorker extends EventTarget {
    postMessage() {
      queueMicrotask(() => this.dispatchEvent(new Event('error')));
    }
    terminate() {}
  }
  vi.stubGlobal('window', {});
  vi.stubGlobal('Worker', BrokenWorker);
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  const engine = await getEngine();
  expect(getEngineMode()).toBe('main-thread');
  expect(await getEngine()).toBe(engine);
  await expect(engine.ping()).resolves.toBe('pong');
});
