/**
 * POST /api/daily/start {date, lead}: registers the signed-in player's one official attempt for today (UTC).
 * Idempotent: a second call returns the existing attempt, whatever its state.
 */
import type { StartDailyResponse } from '@/lib/account/types';
import { startDailyAttempt } from '@/lib/server/daily/attempts';
import { parseStartBody } from '@/lib/server/daily/submission';
import { apiError, checkWriteRequest, json, readJsonBody, requireAccount, withErrors } from '@/lib/server/http';

export const POST = withErrors(async (request) => {
  const refused = checkWriteRequest(request);
  if (refused) return refused;
  const account = await requireAccount(request);
  if (account instanceof Response) return account;
  const read = await readJsonBody(request);
  if (!read.ok) return read.response;
  const parsed = parseStartBody(read.body);
  if (!parsed.ok) return apiError(400, 'invalid', parsed.error);

  const outcome = await startDailyAttempt(account.db, account.userId, parsed.value);
  if (outcome.kind === 'wrong-date') {
    return apiError(409, 'wrong-date', `Only today's Daily (${outcome.today} UTC) can be started.`);
  }
  return json({ attempt: outcome.attempt, created: outcome.kind === 'started' } satisfies StartDailyResponse, outcome.kind === 'started' ? 201 : 200);
});
