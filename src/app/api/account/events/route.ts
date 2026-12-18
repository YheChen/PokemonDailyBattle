/**
 * POST /api/account/events {events}: results of Free Battle, Boss Rush and Custom battles for the player's personal
 * stats. Idempotent per event id. Daily results are refused here: they only arrive through /api/daily/submit.
 */
import { apiError, checkWriteRequest, json, readJsonBody, requireAccount, withErrors } from '@/lib/server/http';
import { applyClientEvents } from '@/lib/server/players';

export const POST = withErrors(async (request) => {
  const refused = checkWriteRequest(request);
  if (refused) return refused;
  const account = await requireAccount(request);
  if (account instanceof Response) return account;
  const read = await readJsonBody(request);
  if (!read.ok) return read.response;
  const outcome = await applyClientEvents(account.db, account.userId, read.body);
  return outcome.ok ? json({ applied: outcome.applied, stats: outcome.stats }) : apiError(400, 'invalid', outcome.error);
});
