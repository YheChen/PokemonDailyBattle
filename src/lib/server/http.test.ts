import { describe, expect, it, vi } from 'vitest';
import { checkWriteRequest, MAX_BODY_BYTES, readJsonBody, requireAccount } from './http';

vi.mock('./auth', () => ({ getSessionUser: async () => ({ id: 'current' }) }));
vi.mock('./db', () => ({ getDb: async () => ({}) }));

describe('expected account on a write', () => {
  const request = (user: string) =>
    new Request('https://daily.test/api/account/events', { method: 'POST', headers: { 'X-Expected-User-Id': user } });

  it('refuses a stale tab instead of applying its outbox to the new session', async () => {
    const result = await requireAccount(request('previous'));
    expect(result).toBeInstanceOf(Response);
    if (!(result instanceof Response)) throw new Error('Expected a refusal');
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: 'account-changed' });
  });

  it('allows the session owner to sync', async () => {
    expect(await requireAccount(request('current'))).toMatchObject({ userId: 'current' });
  });
});

describe('account and Daily JSON bodies', () => {
  const request = (body: string, type = 'application/json; charset=utf-8') =>
    new Request('https://daily.test/api/account', { method: 'POST', headers: { 'Content-Type': type }, body });

  it('accepts JSON with a charset and refuses other media types', async () => {
    const valid = request('{"displayName":"Renée"}');
    expect(checkWriteRequest(valid)).toBeNull();
    expect(await readJsonBody(valid)).toEqual({ ok: true, body: { displayName: 'Renée' } });
    expect(checkWriteRequest(request('{}', 'application/jsonp'))?.status).toBe(415);
    expect(await readJsonBody(request('{'))).toMatchObject({ ok: false, response: { status: 400 } });
  });

  it('limits the bytes read even without Content-Length', async () => {
    const body = JSON.stringify('é'.repeat(MAX_BODY_BYTES / 2));
    const result = await readJsonBody(request(body));
    expect(result).toMatchObject({ ok: false, response: { status: 413 } });
  });
});
