/**
 * POST /api/daily/submit {date, lead, choices, forfeited?, claim?}: verifies the signed-in player's official Daily by
 * replaying their own (p1) choices against the real opponent AI, then stores the result once.
 * See src/lib/server/daily/verify.ts for what is checked.
 */
import type { SubmitDailyResponse } from '@/lib/account/types';
import { submitDailyAttempt } from '@/lib/server/daily/attempts';
import { parseSubmitBody } from '@/lib/server/daily/submission';
import { apiError, checkWriteRequest, json, readJsonBody, requireAccount, withErrors } from '@/lib/server/http';
import { getPlayerStats } from '@/lib/server/players';

// A replay takes well under a second warm and about 1-2 s on a cold start (team generation + engine load).
export const maxDuration = 60;

export const POST = withErrors(async (request) => {
  const refused = checkWriteRequest(request);
  if (refused) return refused;
  const account = await requireAccount(request);
  if (account instanceof Response) return account;
  const read = await readJsonBody(request);
  if (!read.ok) return read.response;
  const parsed = parseSubmitBody(read.body);
  if (!parsed.ok) return apiError(400, 'invalid', parsed.error);

  const outcome = await submitDailyAttempt(account.db, account.userId, parsed.value);
  switch (outcome.kind) {
    case 'verified':
      return json({
        attempt: outcome.attempt,
        stats: await getPlayerStats(account.db, account.userId),
        standing: outcome.standing,
      } satisfies SubmitDailyResponse);
    case 'rejected':
      return apiError(422, outcome.reason, `This Daily run could not be verified: ${outcome.detail}`, { attempt: outcome.attempt });
    case 'no-attempt':
      return apiError(409, 'no-attempt', 'There is no official attempt for this date. Start the Daily while signed in first.');
    case 'closed':
      return apiError(409, 'closed', 'This official attempt is already finished.', { attempt: outcome.attempt });
    case 'too-many-submissions':
      return apiError(429, 'too-many-submissions', 'Too many submissions for this attempt.', { attempt: outcome.attempt });
  }
});
