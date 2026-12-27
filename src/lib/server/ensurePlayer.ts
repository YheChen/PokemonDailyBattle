import { defaultDisplayName } from '@/lib/account/displayName';
import type { Queryable } from './db';

/** Creates the profile (placeholder trainer name) and stats rows of a user on first use. */
export async function ensurePlayer(db: Queryable, userId: string): Promise<void> {
  await db.query('INSERT INTO player_profile (user_id, display_name) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING', [
    userId,
    defaultDisplayName(userId),
  ]);
  await db.query('INSERT INTO player_stats (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
}
