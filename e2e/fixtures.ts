import { test as base, expect, type Page, type Route } from '@playwright/test';

export { expect };

/** What every test starts with in `pc:settings`: battles skip their animations. */
export const E2E_SETTINGS = { battleSpeed: 'instant' } as const;

/** A 1×1 transparent PNG. Served for every Showdown CDN request (sprites, icons, portraits, backgrounds). */
const PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=',
  'base64',
);

/**
 * Base for the seed of each test's `Math.random` stream. Free battles draw their team and battle seeds
 * from `Math.random`, so seeding it makes those battles repeatable. Change it (E2E_SEED=…) to explore
 * other teams and battles.
 */
const SEED_BASE = process.env.E2E_SEED ?? 'pokemon-daily-battle';

/**
 * PokéAPI stand-in for the Pokédex detail page: the genus names the requested dex number, so a test can
 * tell that the right species was asked for.
 */
async function fulfillPokeApi(route: Route, url: URL): Promise<void> {
  const species = /\/pokemon-species\/(\d+)\/?$/.exec(url.pathname);
  if (species) {
    await route.fulfill({
      json: {
        genera: [{ genus: `E2E Pokémon #${species[1]}`, language: { name: 'en' } }],
        flavor_text_entries: [
          { flavor_text: 'Pokédex entry served by the end-to-end PokéAPI stub.', language: { name: 'en' }, version: { name: 'scarlet' } },
        ],
        color: { name: 'blue' },
        habitat: null,
      },
    });
    return;
  }
  if (/\/pokemon\/\d+\/?$/.test(url.pathname)) {
    await route.fulfill({ json: { height: 19, weight: 950 } });
    return;
  }
  await route.fulfill({ status: 404, json: { detail: 'Not found.' } });
}

/**
 * Keeps the page off the network: Showdown CDN images become a 1×1 pixel (the app is built to survive
 * missing sprites), PokéAPI answers from a stub, and any other third-party request is blocked and reported.
 */
async function isolateNetwork(page: Page, isApp: (url: URL) => boolean, report: (problem: string) => void): Promise<void> {
  await page.route(
    (url) => (url.protocol === 'http:' || url.protocol === 'https:') && !isApp(url),
    async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === 'play.pokemonshowdown.com') {
        await route.fulfill({ status: 200, contentType: 'image/png', body: PIXEL_PNG });
      } else if (url.hostname === 'pokeapi.co') {
        await fulfillPokeApi(route, url);
      } else {
        report(`Blocked request to ${url.href} (stub it in e2e/fixtures.ts if the app needs it)`);
        await route.abort('blockedbyclient');
      }
    },
  );
}

/**
 * Runs in the page before any app script. The test's first page load gets instant battles; later loads keep the
 * settings the app saved. `Math.random` is seeded per test and per page load, so a reload carries on with a new
 * stream instead of replaying the first one.
 */
function prepareWindow({ settings, seed }: { settings: string; seed: string }) {
  let load = 0;
  try {
    if (window.localStorage.getItem('pc:settings') === null) window.localStorage.setItem('pc:settings', settings);
    load = Number(window.sessionStorage.getItem('e2e:page-loads') ?? 0);
    window.sessionStorage.setItem('e2e:page-loads', String(load + 1));
  } catch {
    // about:blank and opaque origins have no storage
  }
  const key = load === 0 ? seed : `${seed}#${load}`;
  // mulberry32 seeded from a string hash (cyrb-style), replacing Math.random for this document.
  let h = 1779033703 ^ key.length;
  for (let i = 0; i < key.length; i++) {
    h = Math.imul(h ^ key.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let state = h >>> 0;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const test = base.extend({
  page: async ({ page, baseURL }, use, testInfo) => {
    const appOrigin = new URL(baseURL || 'http://localhost').origin;
    // The app is the configured origin, or the one its pages ended up on (E2E_BASE_URL redirected to https or www).
    const isApp = (url: URL) => url.origin === appOrigin || url.origin === new URL(page.url()).origin;
    const seed = `${SEED_BASE}:${testInfo.titlePath.slice(1).join(' › ')}`;
    testInfo.annotations.push({ type: 'Math.random seed', description: seed });

    // Anything the app throws or logs as an error fails the test, as does a failing request to the app itself.
    const problems: string[] = [];
    page.on('pageerror', (error) => problems.push(`Uncaught error: ${error.message}`));
    page.on('console', (message) => {
      // A failed request also logs "Failed to load resource"; the listeners below report those with their URL.
      if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
        problems.push(`console.error: ${message.text()}`);
      }
    });
    page.on('response', (response) => {
      if (response.status() >= 400 && isApp(new URL(response.url()))) {
        problems.push(`HTTP ${response.status()} for ${response.url()}`);
      }
    });
    page.on('requestfailed', (request) => {
      const error = request.failure()?.errorText ?? 'Request failed';
      // net::ERR_ABORTED is a request the browser cancelled: a navigation away, or a prefetch Next.js superseded.
      if (error !== 'net::ERR_ABORTED' && isApp(new URL(request.url()))) problems.push(`${error} for ${request.url()}`);
    });

    await isolateNetwork(page, isApp, (problem) => problems.push(problem));
    await page.addInitScript(prepareWindow, { settings: JSON.stringify(E2E_SETTINGS), seed });
    await use(page);
    expect(problems, 'the page reported errors').toEqual([]);
  },
});
