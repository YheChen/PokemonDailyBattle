import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountsConfigured, allowedHosts, devLoginEnabled, enabledProviders, getAuth, getSessionUser, hasSessionCookie } from './auth';

const BASE = {
  DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none',
  BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret',
  GITHUB_CLIENT_ID: 'id',
  GITHUB_CLIENT_SECRET: 'secret',
};

describe('accounts configuration', () => {
  it('needs a database, a secret and a provider', () => {
    expect(accountsConfigured({ ...BASE, NODE_ENV: 'development' })).toBe(true);
    for (const key of Object.keys(BASE)) {
      expect(accountsConfigured({ ...BASE, NODE_ENV: 'development', [key]: undefined }), key).toBe(false);
    }
    expect(accountsConfigured({ ...BASE, DATABASE_URL: undefined, POSTGRES_URL: BASE.DATABASE_URL, NODE_ENV: 'development' })).toBe(true);
  });

  it('turns providers on only when both their id and secret are set', () => {
    expect(enabledProviders({ GITHUB_CLIENT_ID: 'id' })).toEqual([]);
    expect(enabledProviders({ ...BASE, GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 's' })).toEqual(['github', 'google']);
  });

  it('allows the local test sign-in only in development', () => {
    expect(devLoginEnabled({ NODE_ENV: 'development', DEV_LOGIN: '1' })).toBe(true);
    expect(devLoginEnabled({ NODE_ENV: 'production', DEV_LOGIN: '1' })).toBe(false);
    expect(devLoginEnabled({ NODE_ENV: 'test', DEV_LOGIN: '1' })).toBe(false);
    const devOnly = { ...BASE, GITHUB_CLIENT_ID: undefined, DEV_LOGIN: '1' };
    expect(accountsConfigured({ ...devOnly, NODE_ENV: 'development' })).toBe(true);
    expect(accountsConfigured({ ...devOnly, NODE_ENV: 'production', BETTER_AUTH_URL: 'https://example.com' })).toBe(false);
  });

  it('stays off in a production build that does not know its host', () => {
    expect(allowedHosts({ NODE_ENV: 'production' })).toEqual([]);
    expect(accountsConfigured({ ...BASE, NODE_ENV: 'production' })).toBe(false);
    expect(accountsConfigured({ ...BASE, NODE_ENV: 'production', BETTER_AUTH_URL: 'https://example.com/' })).toBe(true);
    expect(accountsConfigured({ ...BASE, NODE_ENV: 'production', VERCEL_URL: 'app-abc123.vercel.app' })).toBe(true);
  });

  it('answers on the Vercel hosts and extra hosts, and on localhost outside production', () => {
    const env = {
      NODE_ENV: 'production',
      BETTER_AUTH_URL: 'https://pokemon.example.com',
      VERCEL_PROJECT_PRODUCTION_URL: 'pokemon-daily-battle.vercel.app',
      VERCEL_BRANCH_URL: 'pokemon-daily-battle-git-feature-team.vercel.app',
      VERCEL_URL: 'pokemon-daily-battle-abc123-team.vercel.app',
      AUTH_ALLOWED_HOSTS: ' play.example.com , https://beta.example.com/x ',
    };
    expect(allowedHosts(env)).toEqual([
      'pokemon.example.com',
      'pokemon-daily-battle.vercel.app',
      'pokemon-daily-battle-git-feature-team.vercel.app',
      'pokemon-daily-battle-abc123-team.vercel.app',
      'play.example.com',
      'beta.example.com',
    ]);
    expect(allowedHosts({ NODE_ENV: 'development' })).toEqual(['localhost:*', '127.0.0.1:*']);
  });
});

describe('session lookup', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('recognises the session cookie with and without the secure prefix', () => {
    expect(hasSessionCookie(new Headers({ cookie: 'better-auth.session_token=a.b' }))).toBe(true);
    expect(hasSessionCookie(new Headers({ cookie: 'x=1; __Secure-better-auth.session_token=a.b' }))).toBe(true);
    expect(hasSessionCookie(new Headers({ cookie: 'better-auth.session_data=abc; pc=1' }))).toBe(false);
    expect(hasSessionCookie(new Headers())).toBe(false);
  });

  it('propagates an unavailable session store instead of reporting a sign-out', async () => {
    for (const [key, value] of Object.entries(BASE)) vi.stubEnv(key, value);
    const auth = await getAuth();
    if (!auth) throw new Error('Expected configured auth');
    vi.spyOn(auth.api, 'getSession').mockRejectedValueOnce(new Error('Session store unavailable'));
    const headers = new Headers({ cookie: 'better-auth.session_token=a.b' });
    await expect(getSessionUser(headers)).rejects.toThrow('Session store unavailable');
  });

  it('answers signed-out visitors without reaching the database', async () => {
    for (const [key, value] of Object.entries(BASE)) vi.stubEnv(key, value);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The database URL points at a closed port: any lookup would fail and be logged.
    expect(await getSessionUser(new Headers({ cookie: 'theme=dark' }))).toBeNull();
    expect(await getSessionUser(new Headers())).toBeNull();
    expect(error).not.toHaveBeenCalled();
  });
});
