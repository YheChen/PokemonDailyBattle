import { afterEach, expect, it, vi } from 'vitest';
import { accountApi, signOutOfAccount } from './client';

const signOut = vi.hoisted(() => vi.fn());
vi.mock('better-auth/client', () => ({ createAuthClient: () => ({ signOut }) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

it('sends the intended player separately from the strict Daily payload', async () => {
  const send = vi.fn(async () => Response.json({}));
  vi.stubGlobal('fetch', send);
  const body = { date: '2026-10-24', lead: 1, choices: [], forfeited: true, claim: null };
  await accountApi.submitDaily(body, 'player-1');
  expect(send).toHaveBeenCalledWith('/api/daily/submit', expect.objectContaining({
    headers: expect.objectContaining({ 'X-Expected-User-Id': 'player-1' }),
    body: JSON.stringify(body),
  }));
});

it('reports sign-out transport failures and refused requests, and confirms success', async () => {
  signOut.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ error: {} }).mockResolvedValueOnce({ data: { success: true } });
  expect(await signOutOfAccount()).toMatch(/connection/);
  expect(await signOutOfAccount()).toMatch(/failed/);
  expect(await signOutOfAccount()).toBeNull();
});

it('keeps a truncated success response retryable', async () => {
  vi.stubGlobal('fetch', async () => new Response('{'));
  expect(await accountApi.events([], 'player-1')).toMatchObject({ ok: false, status: 0 });
});
