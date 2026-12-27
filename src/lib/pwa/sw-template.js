/*
 * Pokémon Daily Battle service worker.
 *
 * Served at /sw.js by src/app/sw.js/route.ts, which prepends `const SW_CONFIG = {...}` at build time
 * (see src/lib/pwa/serviceWorker.ts):
 *   version            hash of the build id and the entries below; names this deploy's precache
 *   precache           every /_next/static file of the build plus the files in public/
 *   pages              HTML pages saved for offline play
 *   spritePlaceholder  the UI's last-resort sprite (src/lib/assets/provider.ts)
 *
 * Strategies:
 *   page navigations       network first; a fresh copy replaces the saved one; offline → saved copy → offline notice
 *   /_next/static/*        cache first (content-hashed, so immutable); misses are fetched and kept
 *   public/ files          cache first from this deploy's precache
 *   Next.js RSC requests   left to the network: when one fails offline, the router falls back to a full
 *                          navigation, which is answered from the saved pages
 *   Showdown CDN sprites   cache first with expiry (entry cap + max age). The placeholder sprite is pinned
 *                          in the precache: random teams mostly hold Pokémon never seen online, and the
 *                          sprite components fall back to it when every other image fails.
 */
/* global SW_CONFIG */

const PRECACHE = `pdb-precache-${SW_CONFIG.version}`;
const PRECACHE_PREFIX = 'pdb-precache-';
const SPRITE_CACHE = 'pdb-sprites-v1';
/** Same keys as SPRITE_CACHE; each body is the time the sprite was stored (opaque responses hide their headers). */
const SPRITE_TIMES = 'pdb-sprite-times-v1';
const SPRITE_HOST = 'play.pokemonshowdown.com';
/**
 * The sprite CDN sends no CORS headers, so cached sprites are opaque responses, which Chrome counts at a
 * padded size of several MB each against the origin's storage quota. Keep the cap modest.
 */
const SPRITE_MAX_ENTRIES = 200;
const SPRITE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const PAGES = new Set(SW_CONFIG.pages);
const PRECACHED = new Set(SW_CONFIG.precache);

const OFFLINE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0f1226"><title>Offline · Pokémon Daily Battle</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1226;color:#f1f3ff;font:16px/1.5 system-ui,sans-serif}
  main{max-width:28rem;padding:2rem;text-align:center}
  h1{font-size:1.4rem;color:#f4d35e;margin:0 0 .75rem}
  p{color:#aab0d6;margin:0 0 1.25rem}
  a{display:inline-block;margin:.25rem;padding:.5rem .9rem;border:2px solid #5a6190;border-radius:6px;color:#f1f3ff;text-decoration:none;font-weight:700}
</style></head>
<body><main>
  <h1>You're offline</h1>
  <p>This page hasn't been saved for offline play. Battles, the Daily Challenge and the main pages work offline once you've opened the site online.</p>
  <a href="/">Home</a><a href="/daily">Daily Challenge</a><a href="/battle">Free Battle</a>
</main></body></html>`;

const isImmutable = (pathname) => pathname.startsWith('/_next/static/');

self.addEventListener('install', (event) => {
  event.waitUntil(install());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(activate());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === self.location.origin) {
    // Let the browser handle API requests, including OAuth redirect navigations.
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return;
    if (request.mode === 'navigate') event.respondWith(navigation(event, url));
    else if (request.headers.has('RSC')) return; // flight data: network only (see the header comment)
    else if (isImmutable(url.pathname)) event.respondWith(immutableAsset(event));
    else if (PRECACHED.has(url.pathname)) event.respondWith(precached(request));
    return;
  }

  if (url.hostname === SPRITE_HOST && url.pathname.startsWith('/sprites/')) event.respondWith(sprite(event));
});

async function install() {
  const cache = await caches.open(PRECACHE);
  const downloads = [];
  for (const url of [...SW_CONFIG.precache, ...SW_CONFIG.pages]) {
    if (await cache.match(url)) continue; // kept from an interrupted install of this same version
    // Content-hashed files are identical in every deploy that lists them: copy them from an older precache.
    const previous = isImmutable(url) ? await caches.match(url) : undefined;
    if (previous) await cache.put(url, previous);
    else downloads.push(new Request(url, { cache: isImmutable(url) ? 'default' : 'no-cache' }));
  }
  // All or nothing: if any download fails the install fails, and the browser retries on a later visit.
  await cache.addAll(downloads);
  // An opaque image may exceed the remaining quota even when the whole app fits.
  await pinSpritePlaceholder(cache).catch(() => {});
  await self.skipWaiting();
}

async function pinSpritePlaceholder(cache) {
  const url = SW_CONFIG.spritePlaceholder;
  if (await cache.match(url)) return;
  const response =
    (await caches.match(url)) || (await fetch(new Request(url, { mode: 'no-cors' })).catch(() => undefined));
  // Best effort: offline play works without it, with broken images for unseen Pokémon.
  if (response && (response.ok || response.type === 'opaque')) await cache.put(url, response);
}

async function activate() {
  const names = await caches.keys();
  await Promise.all(names.filter((name) => name.startsWith(PRECACHE_PREFIX) && name !== PRECACHE).map((name) => caches.delete(name)));
  if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
  await self.clients.claim();
}

async function navigation(event, url) {
  // Static pages ignore the query string (e.g. /battle?trainer=cynthia), so one saved copy serves them all.
  const key = url.origin + url.pathname;
  try {
    const response = (await event.preloadResponse) || (await fetch(event.request));
    if (PAGES.has(url.pathname) && response.ok && !response.redirected) {
      const copy = response.clone();
      event.waitUntil(caches.open(PRECACHE).then((cache) => cache.put(key, copy)));
    }
    return response;
  } catch {
    const saved = PAGES.has(url.pathname) ? await caches.match(key) : undefined;
    return saved || new Response(OFFLINE_HTML, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
}

async function immutableAsset(event) {
  const { request } = event;
  // ignoreSearch: deployment ids may be appended as ?dpl=…; the hashed path alone identifies the file.
  const cached = await caches.match(request, { ignoreSearch: true });
  if (cached) return request.destination === 'worker' ? withRequestUrl(cached) : cached;
  const response = await fetch(request);
  if (response.ok) {
    const copy = response.clone();
    event.waitUntil(caches.open(PRECACHE).then((cache) => cache.put(request, copy)));
  }
  return response;
}

/**
 * Turbopack's worker entry (turbopack-worker-*.js) reads its bootstrap config from its own URL fragment
 * (#params=…), and a worker's location is the URL of the response it runs. A cached response keeps the
 * URL it was stored under, which has no fragment, so the worker would fail to start. A constructed
 * Response has no URL; the browser then gives it the request's URL, fragment included.
 */
function withRequestUrl(response) {
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function precached(request) {
  return (await caches.match(request, { cacheName: PRECACHE })) || fetch(request);
}

async function sprite(event) {
  const { request } = event;
  const pinned = await caches.match(request, { cacheName: PRECACHE });
  if (pinned) return pinned;
  const [cache, times] = await Promise.all([caches.open(SPRITE_CACHE), caches.open(SPRITE_TIMES)]);
  const cached = await cache.match(request);
  if (cached && (await isFresh(times, request))) return cached;
  try {
    const response = await fetch(request);
    // No CORS headers on the CDN: image responses are opaque (status 0, unreadable), so keep those as well.
    if (response.ok || response.type === 'opaque') event.waitUntil(remember(cache, times, request, response.clone()));
    return response;
  } catch (error) {
    if (cached) return cached; // expired, but better than a broken image while offline
    throw error;
  }
}

async function isFresh(times, request) {
  const stamp = await times.match(request);
  if (!stamp) return false;
  return Date.now() - Number(await stamp.text()) < SPRITE_MAX_AGE_MS;
}

async function remember(cache, times, request, response) {
  await cache.put(request, response);
  await times.put(request, new Response(String(Date.now())));
  // Keys come back oldest first: drop the oldest entries beyond the cap.
  const keys = await cache.keys();
  const excess = keys.slice(0, Math.max(0, keys.length - SPRITE_MAX_ENTRIES));
  await Promise.all(excess.map((key) => Promise.all([cache.delete(key), times.delete(key)])));
}
