/** POST /api/account/onboard {displayName, import?: {stats}}: the first-sign-in setup (once per account). */
import { apiError, checkWriteRequest, json, readJsonBody, requireAccount, withErrors } from '@/lib/server/http';
import { completeOnboarding } from '@/lib/server/players';

export const POST = withErrors(async (request) => {
  const refused = checkWriteRequest(request);
  if (refused) return refused;
  const account = await requireAccount(request);
  if (account instanceof Response) return account;
  const read = await readJsonBody(request);
  if (!read.ok) return read.response;
  const outcome = await completeOnboarding(account.db, account.userId, read.body);
  if (outcome.ok) return json({ state: outcome.state });
  return apiError(outcome.code === 'already-onboarded' ? 409 : 400, outcome.code, outcome.error);
});
