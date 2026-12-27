import { describe, expect, it, vi } from 'vitest';
import { requireAccount } from './http';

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
