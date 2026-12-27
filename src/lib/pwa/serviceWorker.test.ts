import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRAINERS } from '@/data/trainers';
import { buildServiceWorker, DEV_SERVICE_WORKER, offlinePages, precacheUrls, serviceWorkerConfig, STATIC_PAGES } from './serviceWorker';

const ORIGIN = 'https://daily.test';
const PLACEHOLDER = 'https://play.pokemonshowdown.com/sprites/gen5/substitute.png';
const TEMPLATE = path.join(__dirname, 'sw-template.js');

let root: string;

function write(rel: string, body = 'x') {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'pdb-sw-'));
  write('.next/BUILD_ID', 'build-1\n');
  write('.next/static/chunks/app.js');
  write('.next/static/chunks/app.js.map');
  write('.next/static/chunks/turbopack-worker-abc.js');
  write('.next/static/media/font.woff2');
  write('.next/static/media/engine.worker.abc.ts');
  write('.next/static/build-1/_buildManifest.js');
  write('public/manifest.webmanifest', '{}');
  write('public/icon-512.png');
  write('public/.DS_Store');
  mkdirSync(path.join(root, 'src/lib/pwa'), { recursive: true });
  copyFileSync(TEMPLATE, path.join(root, 'src/lib/pwa/sw-template.js'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('service worker manifest', () => {
  it('precaches public files and client assets, without source maps, TS sources or dot-files', async () => {
    expect(await precacheUrls(root)).toEqual([
      '/_next/static/build-1/_buildManifest.js',
      '/_next/static/chunks/app.js',
      '/_next/static/chunks/turbopack-worker-abc.js',
      '/_next/static/media/font.woff2',
      '/icon-512.png',
      '/manifest.webmanifest',
    ]);
  });

  it('versions the worker by build id and asset list', async () => {
    const a = await serviceWorkerConfig(root);
    expect((await serviceWorkerConfig(root)).version).toBe(a.version);
    write('.next/static/chunks/other.js');
    const b = await serviceWorkerConfig(root);
    expect(b.version).not.toBe(a.version);
    write('.next/BUILD_ID', 'build-2');
    expect((await serviceWorkerConfig(root)).version).not.toBe(b.version);
  });

  it('saves every static page of the app and every trainer page', () => {
    const appDir = path.join(__dirname, '..', '..', 'app');
    const routes: string[] = [];
    const walk = (dir: string, route: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full, `${route}/${name}`);
        else if (name === 'page.tsx') routes.push(route || '/');
      }
    };
    walk(appDir, '');
    // Both routes read request-specific data and must never be saved for offline use.
    const dynamicRoutes = new Set(['/signin', '/leaderboard']);
    const staticRoutes = routes.filter((r) => !dynamicRoutes.has(r) && !r.includes('[') && !r.startsWith('/dev'));
    expect([...staticRoutes].sort()).toEqual([...STATIC_PAGES].sort());
    expect(offlinePages()).toEqual([...STATIC_PAGES, ...TRAINERS.map((t) => `/trainers/${t.id}`)]);
  });

  it('serves a self-removing worker outside production builds', async () => {
    expect(await buildServiceWorker(root, false)).toBe(DEV_SERVICE_WORKER);
    expect(() => new Function(DEV_SERVICE_WORKER)).not.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------------
// The real worker script, run against in-memory Cache Storage and a scripted network.

class MemoryCache {
  readonly entries = new Map<string, Response>();

  constructor(private readonly net: (req: Request) => Promise<Response>) {}

  private static key(input: RequestInfo | URL, ignoreSearch = false): string {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url, ORIGIN);
    url.hash = '';
    if (ignoreSearch) url.search = '';
    return url.href;
  }

  async match(input: RequestInfo | URL, opts: { ignoreSearch?: boolean } = {}): Promise<Response | undefined> {
    const wanted = MemoryCache.key(input, opts.ignoreSearch);
    for (const [key, res] of this.entries) {
      if ((opts.ignoreSearch ? MemoryCache.key(key, true) : key) !== wanted) continue;
      // Like the Cache API: a stored response keeps the URL it was stored under.
      const hit = res.clone();
      Object.defineProperty(hit, 'url', { value: key });
      return hit;
    }
    return undefined;
  }

  async put(input: RequestInfo | URL, res: Response): Promise<void> {
    const key = MemoryCache.key(input);
    this.entries.delete(key); // re-inserted last, like the Cache API's ordered entry list
    this.entries.set(key, res);
  }

  async addAll(requests: Request[]): Promise<void> {
    const responses = await Promise.all(requests.map((r) => this.net(r)));
    if (responses.some((r) => !r.ok)) throw new TypeError('addAll: bad response');
    await Promise.all(responses.map((res, i) => this.put(requests[i], res)));
  }

  async delete(input: RequestInfo | URL): Promise<boolean> {
    return this.entries.delete(MemoryCache.key(input));
  }

  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((key) => new Request(key));
  }
}

class MemoryCacheStorage {
  readonly caches = new Map<string, MemoryCache>();

  constructor(private readonly net: (req: Request) => Promise<Response>) {}

  async open(name: string): Promise<MemoryCache> {
    if (!this.caches.has(name)) this.caches.set(name, new MemoryCache(this.net));
    return this.caches.get(name)!;
  }

  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }

  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }

  async match(input: RequestInfo | URL, opts: { ignoreSearch?: boolean; cacheName?: string } = {}): Promise<Response | undefined> {
    const names = opts.cacheName ? [opts.cacheName] : [...this.caches.keys()];
    for (const name of names) {
      const hit = await this.caches.get(name)?.match(input, opts);
      if (hit) return hit;
    }
    return undefined;
  }
}

type Listener = (event: Record<string, unknown>) => void;

/** A scripted network: `routes` maps URLs to bodies; `offline` makes every request fail like a dropped connection. */
function network() {
  const state = { offline: false, routes: new Map<string, string>(), log: [] as string[] };
  const fetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(new URL(String(input), ORIGIN));
    state.log.push(req.url);
    if (state.offline) throw new TypeError('Failed to fetch');
    const url = new URL(req.url);
    const body = state.routes.get(url.origin + url.pathname) ?? state.routes.get(url.pathname);
    return body === undefined ? new Response('missing', { status: 404 }) : new Response(body, { status: 200 });
  });
  return { state, fetch };
}

async function bootWorker(storage: MemoryCacheStorage, fetch: (req: Request) => Promise<Response>) {
  const source = await buildServiceWorker(root, true);
  const listeners: Record<string, Listener> = {};
  const self = {
    location: new URL(ORIGIN),
    registration: { navigationPreload: { enable: vi.fn(async () => {}) } },
    clients: { claim: vi.fn(async () => {}) },
    skipWaiting: vi.fn(async () => {}),
    addEventListener: (type: string, fn: Listener) => {
      listeners[type] = fn;
    },
  };
  // Relative URLs resolve against the worker's origin, as they do in a real worker scope.
  class WorkerRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, ORIGIN) : input, init);
    }
  }
  new Function('self', 'caches', 'fetch', 'Request', source)(self, storage, fetch, WorkerRequest);

  const extendable = async (type: string) => {
    const pending: Promise<unknown>[] = [];
    listeners[type]({ waitUntil: (p: Promise<unknown>) => pending.push(p) });
    await Promise.all(pending);
  };

  /** Dispatches a fetch event; resolves to the worker's response, or null when it let the request through. */
  const request = async (req: Request): Promise<Response | null> => {
    let responded: Promise<Response> | null = null;
    const pending: Promise<unknown>[] = [];
    listeners.fetch({
      request: req,
      preloadResponse: Promise.resolve(undefined),
      respondWith: (p: Promise<Response>) => {
        responded = p;
      },
      waitUntil: (p: Promise<unknown>) => pending.push(p),
    });
    if (!responded) return null;
    const res = await responded;
    await Promise.all(pending);
    return res;
  };

  return { self, extendable, request };
}

/** A page navigation (the Request constructor refuses mode 'navigate', so set it afterwards). */
function navigate(pathAndQuery: string): Request {
  const req = new Request(`${ORIGIN}${pathAndQuery}`);
  Object.defineProperty(req, 'mode', { value: 'navigate' });
  return req;
}

describe('service worker runtime', () => {
  let net: ReturnType<typeof network>;
  let storage: MemoryCacheStorage;

  beforeEach(async () => {
    net = network();
    storage = new MemoryCacheStorage((req) => net.fetch(req));
    for (const url of await precacheUrls(root)) net.state.routes.set(url, `body of ${url}`);
    for (const page of offlinePages()) net.state.routes.set(page, `<html>${page}</html>`);
    net.state.routes.set(PLACEHOLDER, 'substitute');
  });

  async function installed() {
    const worker = await bootWorker(storage, net.fetch);
    await worker.extendable('install');
    await worker.extendable('activate');
    return worker;
  }

  it('precaches the build, the pages and the placeholder sprite on install, then takes over', async () => {
    const worker = await installed();
    const [name] = await storage.keys();
    expect(name).toMatch(/^pdb-precache-[0-9a-f]{16}$/);
    const cache = await storage.open(name);
    expect(cache.entries.size).toBe((await precacheUrls(root)).length + offlinePages().length + 1);
    expect(await cache.match(PLACEHOLDER)).toBeDefined();
    expect(worker.self.skipWaiting).toHaveBeenCalled();
    expect(worker.self.clients.claim).toHaveBeenCalled();
    expect(worker.self.registration.navigationPreload.enable).toHaveBeenCalled();
  });

  it('reuses unchanged hashed assets from the previous deploy and drops its cache', async () => {
    await installed();
    const [oldName] = await storage.keys();
    write('.next/static/chunks/new.js');
    net.state.routes.set('/_next/static/chunks/new.js', 'new chunk');
    net.state.log.length = 0;

    await installed();
    const names = await storage.keys();
    expect(names).toHaveLength(1);
    expect(names[0]).not.toBe(oldName);
    const downloaded = net.state.log.map((u) => new URL(u).pathname);
    expect(downloaded).toContain('/_next/static/chunks/new.js');
    expect(downloaded).not.toContain('/_next/static/chunks/app.js');
    expect(downloaded).toContain('/battle'); // pages and public files are always re-downloaded
    expect(downloaded).toContain('/manifest.webmanifest');
  });

  it('serves pages network-first and falls back to the saved copy offline, ignoring the query', async () => {
    const worker = await installed();
    net.state.routes.set('/battle', '<html>fresh battle</html>');
    expect(await (await worker.request(navigate('/battle?trainer=cynthia')))!.text()).toBe('<html>fresh battle</html>');

    net.state.offline = true;
    expect(await (await worker.request(navigate('/battle?trainer=red')))!.text()).toBe('<html>fresh battle</html>');
    expect(await (await worker.request(navigate('/daily')))!.text()).toBe('<html>/daily</html>');
  });

  it('shows the offline notice for pages that were never saved', async () => {
    const worker = await installed();
    net.state.offline = true;
    const res = (await worker.request(navigate('/pokedex/25')))!;
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("You're offline");
  });

  it('never intercepts account APIs or OAuth navigations, including offline', async () => {
    const worker = await installed();
    net.state.offline = true;
    expect(await worker.request(new Request(`${ORIGIN}/api/account`))).toBeNull();
    expect(await worker.request(navigate('/api/auth/callback/github?code=test'))).toBeNull();
    for (const path of ['/signin', '/leaderboard']) {
      expect(await storage.match(path)).toBeUndefined();
      expect((await worker.request(navigate(path)))?.status).toBe(503);
    }
  });

  it('leaves RSC requests to the network', async () => {
    const worker = await installed();
    const rsc = new Request(`${ORIGIN}/battle?_rsc=abc`, { headers: { RSC: '1' } });
    expect(await worker.request(rsc)).toBeNull();
  });

  it('serves hashed assets from the cache, even with a deployment query, and keeps runtime misses', async () => {
    const worker = await installed();
    net.state.offline = true;
    const hit = await worker.request(new Request(`${ORIGIN}/_next/static/chunks/app.js?dpl=dpl_123`));
    expect(await hit!.text()).toBe('body of /_next/static/chunks/app.js');
    const worker2 = await worker.request(new Request(`${ORIGIN}/_next/static/chunks/turbopack-worker-abc.js#params=xyz`));
    expect(await worker2!.text()).toBe('body of /_next/static/chunks/turbopack-worker-abc.js');

    net.state.offline = false;
    net.state.routes.set('/_next/static/chunks/late.js', 'late chunk');
    await worker.request(new Request(`${ORIGIN}/_next/static/chunks/late.js`));
    net.state.offline = true;
    expect(await (await worker.request(new Request(`${ORIGIN}/_next/static/chunks/late.js`)))!.text()).toBe('late chunk');
  });

  it('serves worker scripts as fresh responses, so the worker runs at the URL it was requested with', async () => {
    // Turbopack's worker entry reads its config from the fragment of its own URL (#params=…).
    const worker = await installed();
    net.state.offline = true;
    const url = `${ORIGIN}/_next/static/chunks/turbopack-worker-abc.js#params=%5B%5D`;
    const script = await worker.request(new Request(url));
    expect(script!.url).toBe(`${ORIGIN}/_next/static/chunks/turbopack-worker-abc.js`); // stored URL: no fragment

    const workerScript = new Request(url);
    Object.defineProperty(workerScript, 'destination', { value: 'worker' });
    const res = (await worker.request(workerScript))!;
    expect(res.url).toBe(''); // no URL of its own: the browser uses the request's, fragment included
    expect(await res.text()).toBe('body of /_next/static/chunks/turbopack-worker-abc.js');
  });

  it('serves public files from the precache', async () => {
    const worker = await installed();
    net.state.offline = true;
    expect(await (await worker.request(new Request(`${ORIGIN}/manifest.webmanifest`)))!.text()).toBe('body of /manifest.webmanifest');
  });

  describe('sprites', () => {
    const sprite = (name: string) => new Request(`https://play.pokemonshowdown.com/sprites/gen5ani/${name}.gif`);
    const spriteUrl = (name: string) => `https://play.pokemonshowdown.com/sprites/gen5ani/${name}.gif`;

    afterEach(() => {
      vi.useRealTimers();
    });

    it('caches sprites (opaque responses included) and serves them offline', async () => {
      const worker = await installed();
      net.fetch.mockImplementationOnce(async () => {
        const opaque = new Response('gif', { status: 200 });
        Object.defineProperty(opaque, 'type', { value: 'opaque' });
        Object.defineProperty(opaque, 'ok', { value: false });
        return opaque;
      });
      await worker.request(sprite('garchomp'));
      net.state.offline = true;
      expect(await (await worker.request(sprite('garchomp')))!.text()).toBe('gif');
    });

    it('does not refetch fresh sprites, refreshes expired ones and serves them stale when offline', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const worker = await installed();
      net.state.routes.set(spriteUrl('pikachu'), 'v1');
      await worker.request(sprite('pikachu'));
      net.state.log.length = 0;
      expect(await (await worker.request(sprite('pikachu')))!.text()).toBe('v1');
      expect(net.state.log).toEqual([]);

      vi.setSystemTime(new Date('2026-03-01T00:00:00Z'));
      net.state.routes.set(spriteUrl('pikachu'), 'v2');
      expect(await (await worker.request(sprite('pikachu')))!.text()).toBe('v2');

      vi.setSystemTime(new Date('2026-05-01T00:00:00Z'));
      net.state.offline = true;
      expect(await (await worker.request(sprite('pikachu')))!.text()).toBe('v2');
    });

    it('keeps at most 200 sprites, dropping the oldest', async () => {
      const worker = await installed();
      for (let i = 0; i <= 200; i++) {
        net.state.routes.set(spriteUrl(`mon${i}`), `mon${i}`);
        await worker.request(sprite(`mon${i}`));
      }
      const cache = await storage.open('pdb-sprites-v1');
      const times = await storage.open('pdb-sprite-times-v1');
      expect(cache.entries.size).toBe(200);
      expect(times.entries.size).toBe(200);
      expect(await cache.match(spriteUrl('mon0'))).toBeUndefined();
      expect(await cache.match(spriteUrl('mon200'))).toBeDefined();
    });

    it('serves the pinned placeholder offline, and installs without it when it cannot be fetched', async () => {
      const worker = await installed();
      net.state.offline = true;
      expect(await (await worker.request(new Request(PLACEHOLDER)))!.text()).toBe('substitute');

      await storage.delete((await storage.keys()).find((n) => n.startsWith('pdb-precache-'))!);
      net.state.offline = false;
      net.state.routes.delete(PLACEHOLDER);
      write('.next/static/chunks/next-deploy.js');
      net.state.routes.set('/_next/static/chunks/next-deploy.js', 'x');
      const next = await installed();
      expect(next.self.skipWaiting).toHaveBeenCalled();
      const [name] = (await storage.keys()).filter((n) => n.startsWith('pdb-precache-'));
      expect(await (await storage.open(name)).match(PLACEHOLDER)).toBeUndefined();
    });

    it('keeps the app available if the optional placeholder exceeds the quota', async () => {
      const { version } = await serviceWorkerConfig(root);
      const cache = await storage.open(`pdb-precache-${version}`);
      const put = cache.put.bind(cache);
      vi.spyOn(cache, 'put').mockImplementation(async (url, response) => {
        if (url === PLACEHOLDER) throw new DOMException('Storage full', 'QuotaExceededError');
        return put(url, response);
      });
      const worker = await installed();
      net.state.offline = true;
      expect(await (await worker.request(navigate('/battle')))!.text()).toBe('<html>/battle</html>');
    });

    it('ignores other hosts', async () => {
      const worker = await installed();
      expect(await worker.request(new Request('https://pokeapi.co/api/v2/pokemon-species/25'))).toBeNull();
    });
  });
});
