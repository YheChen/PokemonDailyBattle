# Pokémon Daily Battle

A browser Pokémon battle game. You get six random Pokémon from Generations 1–9 and face iconic trainers
(Red, Cynthia, Steven, Leon, N, …). The Pokémon Showdown engine (`@pkmn/sim`) runs battles in your browser.
Optional accounts sync stats across devices and let the server verify Daily results for the leaderboard.

## Modes

| Route | Mode |
| --- | --- |
| `/daily` | **Daily Challenge** — the same team and opponent for everyone each UTC day. Sign in for one official attempt per day. |
| `/signin` | Choose a public trainer name and optionally import this browser's record on first sign-in. |
| `/leaderboard` | Verified Daily results and all-time win streaks. Use `?date=YYYY-MM-DD` for an earlier Daily. |
| `/battle` | **Free Battle** — pick a trainer, generate (and reroll) a team, choose a lead, battle. |
| `/boss-rush` | **Boss Rush** — all 23 trainers in ascending difficulty; optionally keep one team for the whole run. |
| `/custom` | **Custom Battle** — every setting exposed: opponent, generations, level, mode, legendaries, AI difficulty, format. |
| `/trainers` | Trainer roster with full team sets, dialogue and your record against each. |
| `/pokedex` | National Pokédex (1,025 species + forms) with stats, abilities, evolutions and learnsets. |
| `/stats` | Battle history, win rate, streaks, trainers defeated. |
| `/settings` | Player name, battle speed, default AI difficulty, default team settings, reduced motion. |

`/dev/battle` is a developer test bench for the battle screen; it is intentionally not linked from the navigation.

## Setup

Use Node 24 (the version used in CI) and npm.

```bash
npm install
npm run dev        # http://localhost:3000
```

Signed-out play needs no environment variables. The browser saves progress and settings in `localStorage`.
Sprites, trainer portraits and backgrounds come from the Pokémon Showdown CDN. Pokédex flavor text comes
from PokéAPI and stays cached for seven days.

In production, a service worker caches the main pages and battle engine after an online visit. You can play
Free Battle and the signed-out Daily offline. Official attempts need a connection to start. If verification
is interrupted, reconnect with the same account before 02:00 UTC the next day so the browser can retry.

### Try accounts locally

Run `npm run db:dev` in one terminal. It applies the migrations to an in-memory Postgres database (PGlite)
on loopback. Stopping it discards the data. Start Next.js in a second terminal with a temporary secret.

```bash
DATABASE_URL=postgresql://postgres@127.0.0.1:54329/postgres \
DATABASE_POOL_MAX=1 BETTER_AUTH_SECRET="$(openssl rand -hex 32)" DEV_LOGIN=1 \
npm run dev -- --hostname 127.0.0.1
```

Open [local sign-in](http://127.0.0.1:3000/signin) and select **Sign in as test player**. This shortcut
works only in development on localhost. Use it only with a disposable database.

The optional one-time import copies totals, trainer wins, Boss Rush best and recent history. The signed-out
record stays on this device. Account streaks count only verified Daily wins.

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
| `npm run db:dev` | Start a disposable local Postgres database with the schema applied. |
| `npm run db:migrate` | Apply pending SQL files from `db/migrations` to the database in the shell environment. |
| `npm run db:auth-schema` | Check the migrations against Better Auth in PGlite and print any missing SQL. |
| `npm run e2e` | Playwright end-to-end suite against `next start` on the last `npm run build`. See [End-to-end tests](#end-to-end-tests). |
| `npm run e2e:accounts` | Run a signed-in Daily in Chromium with its own dev server and temporary database. |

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

The shared fixture selects instant battles and seeds `Math.random` per test and page load. It blocks service
workers so Playwright can stub Showdown images and PokéAPI responses. Uncaught errors, `console.error` and
failed app requests fail these tests. The offline test enables the service worker, takes Chromium offline
and checks that the Web Worker can still play a turn.

The suite covers the home page's challenger, Free Battle (lead change, FIGHT, POKÉMON, reload and Resume on the
same turn, forfeit, the battle in `/stats`), Daily (start, Exit battle and Leave, Resume offered, Give up recorded
as a loss), Boss Rush and Custom battle starts, the Pokédex search and detail page, and screenshots of the battle
screen.

Run `npm run e2e:accounts` separately with any existing `next dev` for this checkout stopped.
`playwright.accounts.config.ts` starts its own PGlite database on port 54339 and Next dev server on port
3211 with a fresh secret. It ignores `E2E_BASE_URL` and uses the server's actual UTC day. The test signs in,
imports local stats, plays and resumes a worker battle, checks the submitted moves and verified rank,
and confirms that signing out restores the local record.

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

`.github/workflows/ci.yml` runs on pull requests and pushes to `main`. It installs dependencies, checks types,
lint, Vitest, trainer data and the Better Auth schema (`npm run db:auth-schema`), then builds the app. CI runs
the production Playwright suite including screenshots, followed by `npm run e2e:accounts`. Neither suite needs
production credentials. CI caches npm's download cache and `.next/cache`. It runs in the `mcr.microsoft.com/playwright` image, whose
tag must match the `@playwright/test` version in `package.json`, so bump them together. Every run uploads the HTML
report as the `playwright-report` artifact, with a trace for each failed attempt, including one that passed on retry.

Vercel builds and deploys on its own, whatever CI says. To keep a failing change out of `main`, protect the branch
in the repository settings: require a pull request before merging, and require the **Build and test** status check.

## Deploy

For signed-out play, deploy the Next.js App Router app with `npm run build && npm start`. To enable accounts,
set these server-side variables before building and make them available at runtime. Rebuild after changing them.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` or `POSTGRES_URL` | PostgreSQL connection string. Use the pooled URL for Neon. |
| `BETTER_AUTH_SECRET` | A stable secret for this environment. Generate once with `openssl rand -hex 32`. |
| `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` | Configure at least one OAuth provider. Google and Discord use the same variable names with `GOOGLE_` or `DISCORD_` in place of `GITHUB_`. |
| `BETTER_AUTH_URL` | Public origin for self-hosting. Vercel supplies deployment hosts automatically. Use `AUTH_ALLOWED_HOSTS` for additional comma-separated hosts. |

Register the callback `https://<host>/api/auth/callback/<provider>` for each configured provider
(`github`, `google` or `discord`). Keep secrets out of source control and client-side variables.

**Isolate previews.** Use a separate database or Neon branch, secret and OAuth callback for each preview,
or omit the database URL and leave accounts off. The `vercel-build` script migrates **any configured database**
before `next build`, even if OAuth is disabled. On other hosts, run `npm run db:migrate` with the database URL
exported before deploying. A plain `npm run build` skips migrations.

`next.config.ts` allow-lists `play.pokemonshowdown.com` and `raw.githubusercontent.com` for remote images, keeps the
sim's validator-only learnset data out of browser bundles, and sets the headers for `/sw.js`, which `next build`
generates from the build's own asset list.

## Architecture

The full module contract is in [`ARCHITECTURE.md`](./ARCHITECTURE.md). In short:

```
db/migrations    Ordered SQL migrations for Better Auth and the game tables
src/app          Next.js pages and API route handlers
src/components   layout/ ui/ battle/ team/ modes/ trainers/ pokedex/ stats/ settings/ home/ account/
src/lib
  account/       Account API client and shared types
  server/        Better Auth, Postgres, Daily verification and leaderboard queries
  battle/        Session wrapper around @pkmn/sim: createBattleSession / restoreBattleSession,
                 protocol → BattleEvent parsing (@pkmn/protocol + @pkmn/view text), snapshots, legal choices
  ai/            Opponent AI (normal / hard / champion) scored with @smogon/calc damage estimates
  teams/         Deterministic random team generation (@pkmn/randoms sets + learnset fallback + EV spreads)
  game/          Mode logic: daily rotation, boss rush runs, trainer → sets, results → stats, share text
  storage/       SSR-safe localStorage accessors, account mirrors and pending sync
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
* **The browser uses a Web Worker.** Team generation, the sim and the AI run in `src/lib/engine`, with a
  main-thread fallback if worker startup fails. The server independently replays official Daily choices.
* **Heavy libraries load lazily.** `@pkmn/sim`, `@pkmn/randoms` and `@pkmn/dex` are dynamically imported inside
  functions so the landing page stays light.

## Credits and disclaimer

Battle engine, sprites and data: [Pokémon Showdown](https://pokemonshowdown.com) and the `@pkmn` libraries.
Damage calculation: `@smogon/calc`. Species flavor text: [PokéAPI](https://pokeapi.co).

Pokémon and all related names are trademarks of Nintendo, Creatures Inc. and GAME FREAK Inc. This is a non-commercial
fan project and is not affiliated with or endorsed by them.
