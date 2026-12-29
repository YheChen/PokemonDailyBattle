# Pokémon Daily Battle

A browser Pokémon battle game. You get six random Pokémon from Generations 1–9 and face iconic trainers
(Red, Cynthia, Steven, Leon, N, …). Every battle is resolved by the real Pokémon Showdown engine
(`@pkmn/sim`) running entirely in your browser, drawn in a DS-era battle UI with Showdown's Gen 5 animated sprites.

## Modes

| Route | Mode |
| --- | --- |
| `/daily` | **Daily Challenge** — one deterministic team and opponent per UTC day, one official attempt, streaks and a shareable result. |
| `/battle` | **Free Battle** — pick a trainer, generate (and reroll) a team, choose a lead, battle. |
| `/boss-rush` | **Boss Rush** — all 23 trainers in ascending difficulty; optionally keep one team for the whole run. |
| `/custom` | **Custom Battle** — every setting exposed: opponent, generations, level, mode, legendaries, AI difficulty, format. |
| `/trainers` | Trainer roster with full team sets, dialogue and your record against each. |
| `/pokedex` | National Pokédex (1,025 species + forms) with stats, abilities, evolutions and learnsets. |
| `/stats` | Battle history, win rate, streaks, trainers defeated. |
| `/settings` | Player name, battle speed, default AI difficulty, default team settings, reduced motion. |

`/dev/battle` is a developer test bench for the battle screen; it is intentionally not linked from the navigation.

## Setup

Requirements: Node 20+ (Node 25 is used in development) and npm.

```bash
npm install
npm run dev        # http://localhost:3000
```

The app has no backend. All progress (stats, settings, daily records, the in-progress battle for refresh-resume)
is stored in `localStorage`. Sprites, trainer portraits and battle backgrounds are loaded from the
Pokémon Showdown CDN; Pokédex flavor text comes from PokéAPI (cached in `localStorage` for 7 days).

The game is an installable web app. After one online visit a service worker keeps the home page, Free Battle, the
Daily Challenge and the other main pages working offline; sprites are cached as you see them.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Next.js dev server (Turbopack). Next 16 allows one dev server per checkout. |
| `npm run build` / `npm start` | Production build and server. |
| `npm run typecheck` | `tsc --noEmit` over the whole project (including `scripts/`). |
| `npm run lint` | ESLint (`eslint-config-next`, React Compiler rules). |
| `npm test` | Vitest: unit tests under `src/**/*.test.ts` and the cross-module suite in `tests/integration.test.ts`. |
| `npm run validate:trainers [-- id…]` | Checks every trainer set against the Gen 9 dex and learnsets. |
| `npm run check` | typecheck + lint + test + validate:trainers. |
| `npm run e2e` | Playwright end-to-end suite against `next start` on the last `npm run build`. See [End-to-end tests](#end-to-end-tests). |

Standalone TypeScript scripts run with `npx tsx file.mts`.

## End-to-end tests

Playwright drives the production build in Chromium at desktop size and at a 375px phone width (`e2e/`,
`playwright.config.ts`).

```bash
npx playwright install chromium   # once per machine
npm run build
npm run e2e                       # starts `next start` on port 3210, runs the suite, stops the server
npx playwright show-report        # HTML report of the last run, with traces for failures
```

Every test starts with `pc:settings` set to `{"battleSpeed":"instant"}`, so battles don't wait on animations. It
also starts without third-party network access: Showdown CDN requests get a 1×1 PNG, PokéAPI answers from a stub,
and anything else is blocked and fails the test. `Math.random` is seeded per test and page load, so Free Battle
teams and battles repeat from run to run, and every test that reads the date pins the page clock. An uncaught
error, a `console.error` or a failing request to the app fails the test.

The suite covers the home page's challenger, Free Battle (lead change, FIGHT, POKÉMON, reload and Resume on the
same turn, forfeit, the battle in `/stats`), Daily (start, Exit battle and Leave, Resume offered, Give up recorded
as a loss), Boss Rush and Custom battle starts, the Pokédex search and detail page, and screenshots of the battle
screen.

| Variable | Effect |
| --- | --- |
| `E2E_PORT` | Port of the `next start` server (default 3210). |
| `E2E_BASE_URL` | Tests a server that is already running, such as `npm start` on port 3000 or a preview deployment, instead of starting one. |
| `E2E_SEED` | Changes every test's `Math.random` seed, to try other Free Battle teams and battles. The report lists each test's seed. |
| `E2E_VISUAL=1` | Also runs the screenshot tests (`@visual`). |

`e2e/visual.spec.ts` compares the battle screen at the first prompt of a pinned Daily battle, with sprites stubbed,
at both widths. Fonts and anti-aliasing differ between operating systems, so the baselines
(`e2e/__screenshots__/**/*-linux.png`) are rendered in CI's Playwright container, and the test is skipped unless
`E2E_VISUAL=1`. After an intended UI change, regenerate them: run the CI workflow manually with
**update_snapshots** checked (Actions → CI → Run workflow, or
`gh workflow run ci.yml --ref <branch> -f update_snapshots=true`), unzip the `visual-baselines` artifact into
`e2e/__screenshots__/`, and commit it.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`: `npm ci`, typecheck, lint, Vitest,
trainer validation, `next build`, then the Playwright suite, screenshots included, against `next start` on that
build. It caches npm's download cache and `.next/cache`. It runs in the `mcr.microsoft.com/playwright` image, whose
tag must match the `@playwright/test` version in `package.json`, so bump them together. Every run uploads the HTML
report as the `playwright-report` artifact, with a trace for each failed attempt, including one that passed on retry.

Vercel builds and deploys on its own, whatever CI says. To keep a failing change out of `main`, protect the branch
in the repository settings: require a pull request before merging, and require the **Build and test** status check.

## Deploy

The project is a standard Next.js 16 App Router app with no server-side state, so it deploys anywhere Next.js runs
(Vercel, Netlify, a Node host running `npm run build && npm start`). No environment variables are required.
`next.config.ts` allow-lists `play.pokemonshowdown.com` and `raw.githubusercontent.com` for remote images, keeps the
sim's validator-only learnset data out of browser bundles, and sets the headers for `/sw.js`, which `next build`
generates from the build's own asset list.

## Architecture

The full module contract is in [`ARCHITECTURE.md`](./ARCHITECTURE.md). In short:

```
src/app          Next.js routes (thin pages; metadata + a client component in <Suspense>)
src/components   layout/ ui/ battle/ team/ modes/ trainers/ pokedex/ stats/ settings/ home/
src/lib
  battle/        Session wrapper around @pkmn/sim: createBattleSession / restoreBattleSession,
                 protocol → BattleEvent parsing (@pkmn/protocol + @pkmn/view text), snapshots, legal choices
  ai/            Opponent AI (normal / hard / champion) scored with @smogon/calc damage estimates
  teams/         Deterministic random team generation (@pkmn/randoms sets + learnset fallback + EV spreads)
  game/          Mode logic: daily rotation, boss rush runs, trainer → sets, results → stats, share text
  storage/       SSR-safe localStorage accessors (pc:stats, pc:settings, pc:daily:<date>, pc:battle:<saveKey>, pc:bossrush)
  assets/        Asset-provider abstraction (default: Showdown CDN, gen5ani sprites)
  engine/        Web Worker that runs team generation and battles, behind a small typed RPC
  pwa/           Service worker (generated at build time) for offline play
  data/          Shared dex instance, Pokédex index, type colours, PokéAPI cache
src/data/trainers  One file per trainer (23) + arenas; validated by scripts/validate-trainers.mts
tests/           Cross-module integration tests
e2e/             Playwright end-to-end specs, network stubs and the battle driver (see End-to-end tests)
```

Key design points:

* **The engine is the source of truth.** The UI animates the `BattleEvent[]` produced by each turn, then snaps to the
  authoritative `BattleSnapshot` read from the sim before showing the next menu.
* **Battles are saved as input logs.** Refreshing mid-battle replays the seed + teams + every choice through the engine,
  which is deterministic, so the restored battle is identical.
* **Everything is seeded.** Team generation, the battle RNG and the AI's noise all derive from string seeds via the sim's
  `PRNG`, which is what makes the Daily Challenge identical for every player.
* **The engine runs off the main thread.** Team generation, the sim and the AI run in a Web Worker
  (`src/lib/engine`), with a same-thread fallback, so submitting a move or resuming a long battle never freezes the page.
* **Heavy libraries load lazily.** `@pkmn/sim`, `@pkmn/randoms` and `@pkmn/dex` are dynamically imported inside
  functions, so the landing page stays light and all of `src/lib` runs in both Node (tests) and the browser.

## Credits and disclaimer

Battle engine, sprites and data: [Pokémon Showdown](https://pokemonshowdown.com) and the `@pkmn` libraries.
Damage calculation: `@smogon/calc`. Species flavor text: [PokéAPI](https://pokeapi.co).

Pokémon and all related names are trademarks of Nintendo, Creatures Inc. and GAME FREAK Inc. This is a non-commercial
fan project and is not affiliated with or endorsed by them.

## License

This project's own code is released under the [MIT License](LICENSE). The license does not cover Pokémon names,
characters, sprites or other artwork, including where they appear in the screenshots in `e2e/__screenshots__`. Those
belong to their respective owners. The libraries above keep their own licenses.
