/**
 * Signed-in players: profile (public trainer name), personal stats, battle history, the first-sign-in import and
 * the results the browser reports for the modes the server cannot verify.
 *
 * Daily streaks are never stored or imported: they are computed from verified official attempts only, so a
 * streak on the leaderboard cannot be typed into localStorage.
 */
import type { AccountState, AttemptStatus, ClientEvent } from '@/lib/account/types';
import { defaultDisplayName, normalizeDisplayName } from '@/lib/account/displayName';
import type { BattleResult } from '@/lib/battle/types';
import { TRAINERS, getTrainer } from '@/data/trainers';
import { DEFAULT_STATS, type PlayerStats } from '@/lib/storage/types';
import { utcDateKey } from '@/lib/util/seed';
import type { Db, Queryable } from './db';
import { ensurePlayer } from './ensurePlayer';
export { ensurePlayer };
import { addDays, dailyStanding, expireStaleAttempts, listAttemptsSince } from './daily/attempts';
import { parseJson, toInt } from './rows';

/** Battles kept in the stats page history (same cap as the local stats). */
export const HISTORY_LIMIT = 100;
/** Most events one request may carry. */
export const MAX_EVENTS = 50;
const MAX_COUNT = 1_000_000;

/* ---- streaks ---- */

export interface StreakSummary {
  /** Consecutive daily wins ending at `lastDate` (0 when the last official Daily was not a win). */
  current: number;
  longest: number;
  /** Date of the last finished official Daily (won, lost, rejected or abandoned). */
  lastDate: string | null;
}

/** Streaks from finished official attempts sorted by date ascending (in-progress attempts excluded). */
export function computeStreaks(rows: readonly { date: string; status: AttemptStatus }[]): StreakSummary {
  let longest = 0;
  let run = 0;
  let prevWin: string | null = null;
  for (const r of rows) {
    if (r.status === 'won') {
      run = prevWin && addDays(prevWin, 1) === r.date ? run + 1 : 1;
      prevWin = r.date;
      longest = Math.max(longest, run);
    } else {
      run = 0;
      prevWin = null;
    }
  }
  const last = rows.length ? rows[rows.length - 1] : null;
  return { current: last?.status === 'won' ? run : 0, longest, lastDate: last?.date ?? null };
}

async function streaksFor(db: Queryable, userId: string): Promise<StreakSummary> {
  const res = await db.query<{ date: string; status: AttemptStatus }>(
    "SELECT date::text AS date, status FROM daily_attempt WHERE user_id = $1 AND status <> 'in_progress' ORDER BY date",
    [userId],
  );
  return computeStreaks(res.rows);
}

/* ---- stats ---- */

function sanitizeTrainerCounts(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  const obj = parseJson<Record<string, unknown>>(value);
  if (!obj || typeof obj !== 'object') return out;
  for (const [id, n] of Object.entries(obj)) {
    const count = toInt(n, 0);
    if (getTrainer(id) && count > 0) out[id] = Math.min(count, MAX_COUNT);
  }
  return out;
}

export async function getPlayerStats(db: Queryable, userId: string): Promise<PlayerStats> {
  const [statsRes, historyRes, streaks] = await Promise.all([
    db.query('SELECT total_battles, wins, losses, trainers_defeated, best_boss_rush FROM player_stats WHERE user_id = $1', [userId]),
    db.query('SELECT result FROM battle_history WHERE user_id = $1 ORDER BY finished_at DESC, id DESC LIMIT $2', [userId, HISTORY_LIMIT]),
    streaksFor(db, userId),
  ]);
  const row = statsRes.rows[0];
  return {
    ...DEFAULT_STATS,
    totalBattles: toInt(row?.total_battles),
    wins: toInt(row?.wins),
    losses: toInt(row?.losses),
    trainersDefeated: sanitizeTrainerCounts(row?.trainers_defeated),
    bestBossRush: toInt(row?.best_boss_rush),
    currentDailyStreak: streaks.current,
    longestDailyStreak: streaks.longest,
    lastDailyDate: streaks.lastDate,
    history: historyRes.rows.map((r) => parseJson<BattleResult>(r.result)).filter((r): r is BattleResult => !!r),
  };
}

/** Everything the browser mirrors for a signed-in player. */
export async function getAccountState(db: Db, userId: string, now: Date = new Date()): Promise<AccountState> {
  await expireStaleAttempts(db, now);
  await ensurePlayer(db, userId);
  const today = utcDateKey(now);
  const [profileRes, stats, dailies] = await Promise.all([
    db.query('SELECT display_name, onboarded FROM player_profile WHERE user_id = $1', [userId]),
    getPlayerStats(db, userId),
    listAttemptsSince(db, userId, addDays(today, -2)),
  ]);
  const profile = profileRes.rows[0];
  const todays = dailies.find((d) => d.date === today);
  return {
    profile: { displayName: String(profile?.display_name ?? defaultDisplayName(userId)), onboarded: profile?.onboarded === true },
    stats,
    dailies,
    standing: todays && (todays.status === 'won' || todays.status === 'lost') ? await dailyStanding(db, today, userId) : null,
    today,
  };
}

/* ---- untrusted results from the browser ---- */

const CLIENT_MODES = new Set<BattleResult['mode']>(['free', 'boss-rush', 'custom']);

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

function sanitizeTeamStatus(v: unknown): { species: string; fainted: boolean }[] | null {
  if (!Array.isArray(v) || v.length > 6) return null;
  const out: { species: string; fainted: boolean }[] = [];
  for (const p of v) {
    if (!p || typeof p !== 'object') return null;
    const { species, fainted } = p as Record<string, unknown>;
    if (typeof species !== 'string' || !species || species.length > 60 || typeof fainted !== 'boolean') return null;
    out.push({ species, fainted });
  }
  return out;
}

/**
 * A battle result reported by the browser, checked for shape and sane ranges. `allowDaily` is only for the
 * import of local history; live Daily results reach the server through verification alone.
 */
export function sanitizeResult(value: unknown, opts: { allowDaily: boolean; now: Date }): BattleResult | null {
  if (!value || typeof value !== 'object') return null;
  const r = value as Record<string, unknown>;
  const mode = r.mode as BattleResult['mode'];
  if (!(CLIENT_MODES.has(mode) || (opts.allowDaily && mode === 'daily'))) return null;
  if (typeof r.won !== 'boolean' || typeof r.forfeited !== 'boolean') return null;
  if (!isInt(r.turns, 0, 10_000) || !isInt(r.playerRemaining, 0, 6) || !isInt(r.opponentRemaining, 0, 6)) return null;
  const playerTeamStatus = sanitizeTeamStatus(r.playerTeamStatus);
  const opponentTeamStatus = sanitizeTeamStatus(r.opponentTeamStatus);
  if (!playerTeamStatus || !opponentTeamStatus) return null;
  const trainerId = typeof r.trainerId === 'string' && getTrainer(r.trainerId) ? r.trainerId : undefined;
  const finished = typeof r.finishedAt === 'string' ? new Date(r.finishedAt) : null;
  if (!finished || Number.isNaN(finished.getTime())) return null;
  const finishedAt = (finished.getTime() > opts.now.getTime() ? opts.now : finished).toISOString();
  return {
    won: r.won,
    forfeited: r.forfeited,
    turns: r.turns,
    playerRemaining: r.playerRemaining,
    opponentRemaining: r.opponentRemaining,
    playerTeamStatus,
    opponentTeamStatus,
    trainerId,
    mode,
    finishedAt,
  };
}

export type EventsOutcome = { ok: true; applied: number; stats: PlayerStats } | { ok: false; error: string };

/**
 * Applies results reported by the browser (Free Battle, Boss Rush, Custom). Idempotent per event id, so the
 * browser can retry a batch after a network failure without counting a battle twice.
 */
export async function applyClientEvents(db: Db, userId: string, body: unknown, now: Date = new Date()): Promise<EventsOutcome> {
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return { ok: false, error: 'events must be an array.' };
  if (events.length > MAX_EVENTS) return { ok: false, error: `At most ${MAX_EVENTS} events per request.` };
  const parsed: ClientEvent[] = [];
  for (const e of events) {
    const ev = e as Record<string, unknown> | null;
    if (!ev || typeof ev.id !== 'string' || !/^[A-Za-z0-9-]{8,64}$/.test(ev.id)) return { ok: false, error: 'Every event needs an id.' };
    if (ev.type === 'battle') {
      const result = sanitizeResult(ev.result, { allowDaily: false, now });
      if (!result) return { ok: false, error: `Event ${ev.id} has an invalid result (Daily results are only accepted through verification).` };
      parsed.push({ id: ev.id, type: 'battle', result });
    } else if (ev.type === 'bossRushBest' && isInt(ev.defeated, 0, TRAINERS.length)) {
      parsed.push({ id: ev.id, type: 'bossRushBest', defeated: ev.defeated });
    } else {
      return { ok: false, error: `Event ${String(ev.id)} has an unknown type.` };
    }
  }

  await ensurePlayer(db, userId);
  let applied = 0;
  await db.transaction(async (tx) => {
    for (const ev of parsed) {
      if (ev.type === 'bossRushBest') {
        await tx.query('UPDATE player_stats SET best_boss_rush = GREATEST(best_boss_rush, $2), updated_at = now() WHERE user_id = $1', [
          userId,
          ev.defeated,
        ]);
        applied++;
        continue;
      }
      const r = ev.result;
      const inserted = await tx.query(
        `INSERT INTO battle_history (user_id, event_id, source, mode, won, result, finished_at)
         VALUES ($1, $2, 'client', $3, $4, $5::jsonb, $6) ON CONFLICT (user_id, event_id) DO NOTHING RETURNING id`,
        [userId, ev.id, r.mode, r.won, JSON.stringify(r), r.finishedAt],
      );
      if (!inserted.rows.length) continue;
      await tx.query(
        `UPDATE player_stats SET total_battles = total_battles + 1, wins = wins + $2, losses = losses + $3,
           trainers_defeated = CASE WHEN $4::text IS NULL THEN trainers_defeated
             ELSE jsonb_set(trainers_defeated, ARRAY[$4::text], to_jsonb(COALESCE((trainers_defeated ->> $4::text)::int, 0) + 1)) END,
           updated_at = now()
         WHERE user_id = $1`,
        [userId, r.won ? 1 : 0, r.won ? 0 : 1, r.won && r.trainerId ? r.trainerId : null],
      );
      applied++;
    }
  });
  return { ok: true, applied, stats: await getPlayerStats(db, userId) };
}

/* ---- profile, onboarding and the import of local stats ---- */

export type ProfileOutcome = { ok: true; state: AccountState } | { ok: false; error: string; code: string };

export async function renamePlayer(db: Db, userId: string, displayName: unknown, now: Date = new Date()): Promise<ProfileOutcome> {
  const check = normalizeDisplayName(displayName);
  if (!check.ok) return { ok: false, error: check.error, code: 'invalid-name' };
  await ensurePlayer(db, userId);
  await db.query('UPDATE player_profile SET display_name = $2, updated_at = now() WHERE user_id = $1', [userId, check.name]);
  return { ok: true, state: await getAccountState(db, userId, now) };
}

interface ImportedStats {
  wins: number;
  losses: number;
  trainersDefeated: Record<string, number>;
  bestBossRush: number;
  history: BattleResult[];
}

/** Local stats offered for import, checked for sane ranges. Streak fields are ignored on purpose. */
export function sanitizeImport(value: unknown, now: Date): ImportedStats | null {
  const stats = (value as { stats?: unknown } | null)?.stats as Record<string, unknown> | undefined;
  if (!stats || typeof stats !== 'object') return null;
  const wins = isInt(stats.wins, 0, MAX_COUNT) ? stats.wins : 0;
  const losses = isInt(stats.losses, 0, MAX_COUNT) ? stats.losses : 0;
  const bestBossRush = isInt(stats.bestBossRush, 0, TRAINERS.length) ? stats.bestBossRush : 0;
  const history = Array.isArray(stats.history)
    ? stats.history
        .slice(0, HISTORY_LIMIT)
        .map((h) => sanitizeResult(h, { allowDaily: true, now }))
        .filter((h): h is BattleResult => !!h)
    : [];
  return { wins, losses, trainersDefeated: sanitizeTrainerCounts(stats.trainersDefeated), bestBossRush, history };
}

/**
 * Completes the first-sign-in dialog: sets the trainer name and, when `importStats` is given, adds this device's
 * local totals, trainer record, Boss Rush best and history to the account. Runs at most once per account.
 */
export async function completeOnboarding(db: Db, userId: string, body: unknown, now: Date = new Date()): Promise<ProfileOutcome> {
  const input = (body ?? {}) as { displayName?: unknown; import?: unknown };
  const check = normalizeDisplayName(input.displayName);
  if (!check.ok) return { ok: false, error: check.error, code: 'invalid-name' };
  const imported = input.import == null ? null : sanitizeImport(input.import, now);
  if (input.import != null && !imported) return { ok: false, error: 'The stats to import are not valid.', code: 'invalid-import' };

  await ensurePlayer(db, userId);
  const done = await db.transaction(async (tx) => {
    const res = await tx.query(
      `UPDATE player_profile SET display_name = $2, onboarded = true, updated_at = now(),
         imported_at = CASE WHEN $3 THEN now() ELSE imported_at END
       WHERE user_id = $1 AND onboarded = false RETURNING user_id`,
      [userId, check.name, !!imported],
    );
    if (!res.rows.length) return false;
    if (imported) {
      await tx.query(
        `UPDATE player_stats SET
           total_battles = total_battles + $2 + $3, wins = wins + $2, losses = losses + $3,
           best_boss_rush = GREATEST(best_boss_rush, $4),
           trainers_defeated = COALESCE((
             SELECT jsonb_object_agg(key, total) FROM (
               SELECT key, sum(value::int) AS total FROM (
                 SELECT key, value FROM jsonb_each_text(trainers_defeated)
                 UNION ALL SELECT key, value FROM jsonb_each_text($5::jsonb)
               ) merged GROUP BY key
             ) sums
           ), '{}'::jsonb),
           updated_at = now()
         WHERE user_id = $1`,
        [userId, imported.wins, imported.losses, imported.bestBossRush, JSON.stringify(imported.trainersDefeated)],
      );
      for (let i = 0; i < imported.history.length; i++) {
        const r = imported.history[i];
        await tx.query(
          `INSERT INTO battle_history (user_id, event_id, source, mode, won, result, finished_at)
           VALUES ($1, $2, 'import', $3, $4, $5::jsonb, $6) ON CONFLICT (user_id, event_id) DO NOTHING`,
          [userId, `import:${i}`, r.mode, r.won, JSON.stringify(r), r.finishedAt],
        );
      }
    }
    return true;
  });
  if (!done) return { ok: false, error: 'This account has already been set up.', code: 'already-onboarded' };
  return { ok: true, state: await getAccountState(db, userId, now) };
}
