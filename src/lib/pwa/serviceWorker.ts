/**
 * Builds the service worker script served at /sw.js (src/app/sw.js/route.ts).
 *
 * The route is prerendered once by `next build`. By then the client bundles are in .next/static and
 * .next/BUILD_ID exists, so the script can list every hashed asset of this deploy for precaching and
 * carry a version that changes whenever the deploy does. The worker's code is the plain script
 * sw-template.js; this module prepends its configuration (`SW_CONFIG`).
 *
 * Development builds get a worker that removes itself instead: dev assets must always come from the
 * dev server, and a worker left behind by a production build on the same origin would cache them.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { TRAINERS } from '@/data/trainers';
import { assets } from '@/lib/assets/provider';

export interface ServiceWorkerConfig {
  /** Names this deploy's precache: hash of the build id and everything below. */
  version: string;
  /** /_next/static assets and public/ files, precached on install. */
  precache: string[];
  /** HTML pages saved for offline play. */
  pages: string[];
  /** The UI's last-resort sprite, pinned with the precache so unseen Pokémon still get a picture offline. */
  spritePlaceholder: string;
}

/** Static pages saved for offline play (plus every trainer page). Other pages show an offline notice. */
export const STATIC_PAGES = ['/', '/daily', '/battle', '/boss-rush', '/custom', '/trainers', '/pokedex', '/stats', '/settings', '/about'];

export function offlinePages(): string[] {
  return [...STATIC_PAGES, ...TRAINERS.map((t) => `/trainers/${t.id}`)];
}

/** Source maps, and the TypeScript source Turbopack copies next to a `new Worker(new URL(…))` bundle. */
const NOT_PRECACHED = /\.(map|ts|tsx)$/;

/** Files below `dir` as POSIX paths relative to it (dot-files skipped). */
async function listFiles(dir: string, sub = ''): Promise<string[]> {
  const entries = await readdir(/* turbopackIgnore: true */ path.join(dir, sub), { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter((entry) => !entry.name.startsWith('.'))
      .map(async (entry) => {
        const rel = sub ? `${sub}/${entry.name}` : entry.name;
        if (entry.isDirectory()) return listFiles(dir, rel);
        return entry.isFile() ? [rel] : [];
      }),
  );
  return nested.flat();
}

/** Every precached URL for the build in `root`: public/ files and .next/static assets. */
export async function precacheUrls(root: string): Promise<string[]> {
  const [assets, publicFiles] = await Promise.all([
    listFiles(path.join(root, '.next', 'static')),
    listFiles(path.join(root, 'public')).catch(() => [] as string[]),
  ]);
  return [
    ...publicFiles.map((file) => `/${encodeURI(file)}`),
    ...assets.filter((file) => !NOT_PRECACHED.test(file)).map((file) => `/_next/static/${encodeURI(file)}`),
  ].sort();
}

export async function serviceWorkerConfig(root: string): Promise<ServiceWorkerConfig> {
  const [buildId, precache] = await Promise.all([
    readFile(/* turbopackIgnore: true */ path.join(root, '.next', 'BUILD_ID'), 'utf8').then(
      (id) => id.trim(),
      () => 'unknown',
    ),
    precacheUrls(root),
  ]);
  const pages = offlinePages();
  const spritePlaceholder = assets.placeholder();
  const version = createHash('sha256')
    .update(JSON.stringify([buildId, precache, pages, spritePlaceholder]))
    .digest('hex')
    .slice(0, 16);
  return { version, precache, pages, spritePlaceholder };
}

export const DEV_SERVICE_WORKER = `// Development build: no offline support. Replaces a worker left by a production build on this origin,
// deletes its caches and unregisters, so dev assets always come from the dev server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('pdb-')).map((name) => caches.delete(name)));
    await self.registration.unregister();
  })());
});
`;

/** The /sw.js script for the project in `root`. */
export async function buildServiceWorker(
  root: string = process.cwd(),
  production: boolean = process.env.NODE_ENV === 'production',
): Promise<string> {
  if (!production) return DEV_SERVICE_WORKER;
  const [config, template] = await Promise.all([
    serviceWorkerConfig(root),
    readFile(/* turbopackIgnore: true */ path.join(root, 'src', 'lib', 'pwa', 'sw-template.js'), 'utf8'),
  ]);
  return `'use strict';\nconst SW_CONFIG = ${JSON.stringify(config)};\n\n${template}`;
}
