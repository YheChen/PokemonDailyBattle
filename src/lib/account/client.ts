/**
 * Browser side of accounts: the Better Auth client (sign-in redirects, sign-out) and typed calls to the account
 * and Daily APIs. Every call resolves to a result object instead of throwing.
 */
import { createAuthClient } from 'better-auth/client';
import type {
  AccountState,
  ApiError,
  ImportPayload,
  StartDailyResponse,
  SubmitDailyResponse,
} from './types';
import type { AccountEvent } from '@/lib/storage';
import type { PlayerStats } from '@/lib/storage/types';

let authClient: ReturnType<typeof createAuthClient> | null = null;

function auth() {
  // Same origin: the auth routes live at /api/auth on whichever host served the page.
  authClient ??= createAuthClient();
  return authClient;
}

/** Starts the OAuth redirect for a provider; returns an error message if it could not start. */
export async function signInWith(provider: string, callbackURL: string): Promise<string | null> {
  try {
    const res = await auth().signIn.social({ provider, callbackURL, errorCallbackURL: '/signin' });
    return res.error ? res.error.message ?? 'Sign-in failed.' : null;
  } catch {
    return 'Could not reach the server. Check your connection and try again.';
  }
}

export async function signOutOfAccount(): Promise<string | null> {
  try {
    const res = await auth().signOut();
    return res.data?.success ? null : 'Sign-out failed. Try again.';
  } catch {
    return 'Could not sign out. Check your connection and try again.';
  }
}

/** Local development only (`/api/dev/login`, see the README). */
export async function devSignIn(name: string): Promise<string | null> {
  const res = await call<{ ok: true }>('/api/dev/login', 'POST', { name });
  return res.ok ? null : res.error.error;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; error: ApiError };

async function call<T>(path: string, method: 'GET' | 'POST' | 'PATCH' = 'GET', body?: unknown, expectedUserId?: string): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(expectedUserId ? { 'X-Expected-User-Id': expectedUserId } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as unknown;
    if (res.ok && !data) {
      return { ok: false, status: 0, error: { error: 'Incomplete server response. Please try again.', code: 'network' } };
    }
    if (res.ok) return { ok: true, data: data as T };
    const error = (data && typeof data === 'object' && 'error' in data ? data : { error: `Request failed (${res.status}).`, code: 'http' }) as ApiError;
    return { ok: false, status: res.status, error };
  } catch {
    return { ok: false, status: 0, error: { error: 'Could not reach the server. Check your connection.', code: 'network' } };
  }
}

export interface AccountResponse {
  enabled: boolean;
  user: { id: string } | null;
  state?: AccountState;
}

export interface DailyRunBody {
  date: string;
  lead: number;
  choices: string[];
  forfeited: boolean;
  claim: { won: boolean; turns?: number; pokemonLeft?: number } | null;
}

export const accountApi = {
  get: () => call<AccountResponse>('/api/account'),
  rename: (displayName: string, uid: string) => call<{ state: AccountState }>('/api/account', 'PATCH', { displayName }, uid),
  onboard: (displayName: string, importStats: ImportPayload | null, uid: string) =>
    call<{ state: AccountState }>('/api/account/onboard', 'POST', { displayName, import: importStats }, uid),
  events: (events: AccountEvent[], uid: string) => call<{ applied: number; stats: PlayerStats }>('/api/account/events', 'POST', { events }, uid),
  startDaily: (date: string, lead: number, uid: string) => call<StartDailyResponse>('/api/daily/start', 'POST', { date, lead }, uid),
  submitDaily: (body: DailyRunBody, uid: string) => call<SubmitDailyResponse>('/api/daily/submit', 'POST', body, uid),
};
