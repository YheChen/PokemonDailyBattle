/**
 * Accounts (Better Auth). Optional: with no database, no BETTER_AUTH_SECRET or no sign-in provider configured,
 * `getAuth()` returns null and the game runs signed-out exactly as before.
 *
 * Users, sessions and OAuth accounts live in the same Postgres as the game tables (see db/migrations).
 * Social providers turn on when their client id + secret are present in the environment.
 */
import { betterAuth, type BetterAuthOptions, type BetterAuthPlugin } from 'better-auth';
import { getSessionCookie } from 'better-auth/cookies';
import { nextCookies } from 'better-auth/next-js';
import type { Pool } from 'pg';
import { databaseUrl, getPool } from './db';

export const SOCIAL_PROVIDERS = ['github', 'google', 'discord'] as const;
export type SocialProviderId = (typeof SOCIAL_PROVIDERS)[number];

export const PROVIDER_LABELS: Record<SocialProviderId, string> = {
  github: 'GitHub',
  google: 'Google',
  discord: 'Discord',
};

type Env = Record<string, string | undefined>;

const PROVIDER_ENV: Record<SocialProviderId, readonly [id: string, secret: string]> = {
  github: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'],
  google: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  discord: ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET'],
};

/** Social providers whose client id and secret are both set. */
export function enabledProviders(env: Env = process.env): SocialProviderId[] {
  return SOCIAL_PROVIDERS.filter((p) => !!env[PROVIDER_ENV[p][0]] && !!env[PROVIDER_ENV[p][1]]);
}

/**
 * The local-only test sign-in (`/api/dev/login`). It exists for `next dev` with DEV_LOGIN=1 and nowhere else:
 * production builds always run with NODE_ENV=production, so it can never be switched on in a deployment.
 */
export function devLoginEnabled(env: Env = process.env): boolean {
  return env.NODE_ENV === 'development' && env.DEV_LOGIN === '1';
}

/**
 * True when signing in can work: a database, a signing secret, at least one way to sign in and a host to serve it
 * on (always known on Vercel; a production build elsewhere needs BETTER_AUTH_URL).
 */
export function accountsConfigured(env: Env = process.env): boolean {
  return (
    !!databaseUrl(env) &&
    !!env.BETTER_AUTH_SECRET &&
    (enabledProviders(env).length > 0 || devLoginEnabled(env)) &&
    allowedHosts(env).length > 0
  );
}

/** Better Auth's cookie name prefix, shared by the server options and the signed-out shortcut below. */
const COOKIE_PREFIX = 'better-auth';

function hostOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value.includes('://') ? value : `https://${value}`).host || null;
  } catch {
    return null;
  }
}

/**
 * Hosts the auth server answers on: the production domain, this deployment and its branch alias on Vercel,
 * any extra hosts in AUTH_ALLOWED_HOSTS (comma-separated), and localhost outside production builds.
 */
export function allowedHosts(env: Env = process.env): string[] {
  const hosts = new Set<string>();
  for (const v of [env.BETTER_AUTH_URL, env.VERCEL_PROJECT_PRODUCTION_URL, env.VERCEL_BRANCH_URL, env.VERCEL_URL]) {
    const host = hostOf(v);
    if (host) hosts.add(host);
  }
  for (const extra of (env.AUTH_ALLOWED_HOSTS ?? '').split(',')) {
    const host = hostOf(extra.trim());
    if (host) hosts.add(host);
  }
  if (env.NODE_ENV !== 'production') {
    hosts.add('localhost:*');
    hosts.add('127.0.0.1:*');
  }
  return [...hosts];
}

/** Where a request for an unknown host is anchored (never used to build a redirect for an allowed host). */
export function fallbackBaseURL(env: Env = process.env): string {
  if (env.BETTER_AUTH_URL) return env.BETTER_AUTH_URL.replace(/\/+$/, '');
  if (env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return 'http://localhost:3000';
}

function trustedOrigins(env: Env): string[] {
  return allowedHosts(env).map((h) => (h.startsWith('localhost') || h.startsWith('127.0.0.1') ? `http://${h}` : `https://${h}`));
}

/** The Better Auth configuration. Exported for the schema script and the tests. */
export function authOptions(pool: Pool, env: Env = process.env, extraPlugins: BetterAuthPlugin[] = []): BetterAuthOptions {
  const socialProviders: NonNullable<BetterAuthOptions['socialProviders']> = {};
  for (const p of enabledProviders(env)) {
    const [idKey, secretKey] = PROVIDER_ENV[p];
    socialProviders[p] = { clientId: env[idKey] as string, clientSecret: env[secretKey] as string };
  }
  return {
    appName: 'Pokémon Daily Battle',
    secret: env.BETTER_AUTH_SECRET,
    baseURL: { allowedHosts: allowedHosts(env), fallback: fallbackBaseURL(env) },
    trustedOrigins: trustedOrigins(env),
    database: pool,
    socialProviders,
    session: {
      // Session lookups read a signed cookie for five minutes before going back to the database.
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    telemetry: { enabled: false },
    advanced: { cookiePrefix: COOKIE_PREFIX },
    plugins: [nextCookies(), ...extraPlugins],
  };
}

export function createAuth(pool: Pool, env: Env = process.env, extraPlugins: BetterAuthPlugin[] = []) {
  return betterAuth(authOptions(pool, env, extraPlugins));
}

export type Auth = ReturnType<typeof createAuth>;

let authPromise: Promise<Auth | null> | null = null;

/** The shared auth server, or null when accounts are not configured. */
export function getAuth(): Promise<Auth | null> {
  if (!authPromise) {
    authPromise = (async () => {
      if (!accountsConfigured()) return null;
      const pool = await getPool();
      return pool ? createAuth(pool) : null;
    })();
  }
  return authPromise;
}

export interface SessionUser {
  id: string;
}

/** Whether a request carries a session cookie at all (its signature and expiry are not checked here). */
export function hasSessionCookie(headers: Headers): boolean {
  return getSessionCookie(headers, { cookiePrefix: COOKIE_PREFIX }) !== null;
}

/** The signed-in user for a request, or null (signed out, expired, or accounts not configured). */
export async function getSessionUser(headers: Headers): Promise<SessionUser | null> {
  // Signed-out visitors are answered without the database, so it can sleep while only they are playing.
  if (!hasSessionCookie(headers)) return null;
  const auth = await getAuth();
  if (!auth) return null;
  // A lookup failure must reach the route's error handler. Returning null would
  // tell a signed-in browser to switch its saves to the signed-out scope.
  const session = await auth.api.getSession({ headers });
  return session?.user?.id ? { id: session.user.id } : null;
}
