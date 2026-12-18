/**
 * GET /api/account: the signed-in player's profile, stats and recent official Dailies ({user: null} when signed out).
 * PATCH /api/account {displayName}: renames the player's public trainer name.
 */
import { getSessionUser } from '@/lib/server/auth';
import { getDb } from '@/lib/server/db';
import { apiError, checkWriteRequest, json, readJsonBody, requireAccount, withErrors } from '@/lib/server/http';
import { getAccountState, renamePlayer } from '@/lib/server/players';

export const GET = withErrors(async (request) => {
  const db = await getDb();
  if (!db) return json({ user: null, enabled: false });
  const user = await getSessionUser(request.headers);
  if (!user) return json({ user: null, enabled: true });
  return json({ user, enabled: true, state: await getAccountState(db, user.id) });
});

export const PATCH = withErrors(async (request) => {
  const refused = checkWriteRequest(request);
  if (refused) return refused;
  const account = await requireAccount(request);
  if (account instanceof Response) return account;
  const read = await readJsonBody(request);
  if (!read.ok) return read.response;
  const outcome = await renamePlayer(account.db, account.userId, (read.body as { displayName?: unknown } | null)?.displayName);
  return outcome.ok ? json({ state: outcome.state }) : apiError(400, outcome.code, outcome.error);
});
