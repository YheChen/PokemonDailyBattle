/** Small helpers shared by the account and Daily route handlers. */
import type { ApiError } from '@/lib/account/types';
import { getSessionUser } from './auth';
import { getDb, type Db } from './db';

/** Largest request body accepted (a 1500-choice Daily run or a 100-battle import fit comfortably). */
export const MAX_BODY_BYTES = 256 * 1024;

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function apiError(status: number, code: string, error: string, extra: Partial<ApiError> = {}): Response {
  return json({ error, code, ...extra } satisfies ApiError, status);
}

/**
 * Refuses requests a browser would only send cross-site: a foreign Origin, or a body that is not JSON (a JSON
 * request from another site needs a CORS preflight, which these routes never grant).
 */
export function checkWriteRequest(request: Request): Response | null {
  const origin = request.headers.get('origin');
  if (origin) {
    const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      /* malformed */
    }
    if (!originHost || originHost !== host) return apiError(403, 'bad-origin', 'Cross-site requests are not accepted.');
  }
  const type = request.headers.get('content-type') ?? '';
  if (type.split(';', 1)[0].trim().toLowerCase() !== 'application/json') return apiError(415, 'bad-content-type', 'Send a JSON body.');
  return null;
}

export async function readJsonBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
  // Bound the stream before decoding. Content-Length can be absent, and string.length counts UTF-16 units.
  const tooLarge = () => ({ ok: false as const, response: apiError(413, 'too-large', 'The request body is too large.') });
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES) return tooLarge();
  const reader = request.body?.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          return tooLarge();
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    }
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: apiError(400, 'bad-json', 'The request body is not valid JSON.') };
  } finally {
    reader?.releaseLock();
  }
}

export interface AccountContext {
  db: Db;
  userId: string;
}

/** The database and the signed-in user, or the error response to return. */
export async function requireAccount(request: Request): Promise<AccountContext | Response> {
  const db = await getDb();
  if (!db) return apiError(503, 'accounts-disabled', 'Accounts are not configured on this server.');
  const user = await getSessionUser(request.headers);
  if (!user) return apiError(401, 'signed-out', 'Sign in to do this.');
  // A different tab may have changed the session since this tab queued a result.
  // The cookie authenticates the request. The client can only narrow its scope.
  const expected = request.headers.get('X-Expected-User-Id');
  if (expected !== null && expected !== user.id) {
    return apiError(409, 'account-changed', 'The signed-in account changed. Reload before trying again.');
  }
  return { db, userId: user.id };
}

/** Wraps a handler so an unexpected failure returns a JSON 500 instead of an HTML error page. */
export function withErrors(handler: (request: Request) => Promise<Response>): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      return await handler(request);
    } catch (err) {
      console.error(`[api] ${request.method} ${new URL(request.url).pathname} failed`, err);
      return apiError(500, 'server-error', 'Something went wrong on the server. Try again in a moment.');
    }
  };
}
