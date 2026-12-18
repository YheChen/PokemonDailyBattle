/**
 * Official Daily attempts: one per account per UTC date (the table's primary key), registered when the battle
 * starts and finalized exactly once by a verified (or rejected) submission.
 */
import type { DailyStanding, OfficialDaily } from '@/lib/account/types';
import { getDailyInfo } from '@/lib/game/daily';
import { utcDateKey } from '@/lib/util/seed';
import type { Db, Queryable } from '../db';
import { ensurePlayer } from '../ensurePlayer';
import { ATTEMPT_COLUMNS, toAttempt, toInt } from '../rows';
import type { StartBody, SubmitBody } from './submission';
import { replayDailyRun, type DailyClaim, type DailyRun, type RejectReason, type RunVerdict } from './verify';

/** An attempt started on date D can be submitted until this many hours into D + 1 (a battle across midnight). */
export const SUBMIT_GRACE_HOURS = 2;
/** Submissions per attempt (transport retries); every semantic failure is final on the first try anyway. */
export const MAX_SUBMISSIONS = 5;

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The oldest date whose in-progress attempt may still be submitted at `now`. */
export function oldestOpenDate(now: Date): string {
  const today = utcDateKey(now);
  return now.getUTCHours() < SUBMIT_GRACE_HOURS ? addDays(today, -1) : today;
}

/** Marks attempts that can no longer be submitted as abandoned (they count as a missed day). */
export async function expireStaleAttempts(db: Queryable, now: Date): Promise<number> {
  const res = await db.query(
    "UPDATE daily_attempt SET status = 'abandoned', finished_at = $2 WHERE status = 'in_progress' AND date < $1::date",
    [oldestOpenDate(now), now.toISOString()],
  );
  return res.rowCount;
}

export async function getAttempt(db: Queryable, userId: string, date: string): Promise<OfficialDaily | null> {
  const res = await db.query(`SELECT ${ATTEMPT_COLUMNS} FROM daily_attempt WHERE user_id = $1 AND date = $2::date`, [userId, date]);
  return res.rows[0] ? toAttempt(res.rows[0]) : null;
}

/** Official attempts on or after `since`, newest first. */
export async function listAttemptsSince(db: Queryable, userId: string, since: string): Promise<OfficialDaily[]> {
  const res = await db.query(
    `SELECT ${ATTEMPT_COLUMNS} FROM daily_attempt WHERE user_id = $1 AND date >= $2::date ORDER BY date DESC`,
    [userId, since],
  );
  return res.rows.map(toAttempt);
}

export type StartOutcome =
  | { kind: 'started' | 'existing'; attempt: OfficialDaily }
  | { kind: 'wrong-date'; today: string };

/**
 * Registers today's official attempt with its lead. Idempotent: a second call returns the existing attempt
 * (in progress, finished, rejected or abandoned) and never creates another one.
 */
export async function startDailyAttempt(db: Db, userId: string, body: StartBody, now: Date = new Date()): Promise<StartOutcome> {
  const today = utcDateKey(now);
  if (body.date !== today) return { kind: 'wrong-date', today };
  await expireStaleAttempts(db, now);
  await ensurePlayer(db, userId);
  const info = getDailyInfo(body.date);
  const inserted = await db.query(
    `INSERT INTO daily_attempt (user_id, date, trainer_id, lead, started_at) VALUES ($1, $2::date, $3, $4, $5)
     ON CONFLICT (user_id, date) DO NOTHING RETURNING ${ATTEMPT_COLUMNS}`,
    [userId, body.date, info.trainerId, body.lead, now.toISOString()],
  );
  if (inserted.rows[0]) return { kind: 'started', attempt: toAttempt(inserted.rows[0]) };
  const existing = await getAttempt(db, userId, body.date);
  if (!existing) throw new Error('daily attempt vanished after a conflicting insert');
  return { kind: 'existing', attempt: existing };
}

export type SubmitOutcome =
  | { kind: 'verified'; attempt: OfficialDaily; standing: DailyStanding }
  | { kind: 'rejected'; attempt: OfficialDaily; reason: RejectReason | 'lead-mismatch'; detail: string }
  | { kind: 'no-attempt' }
  | { kind: 'closed'; attempt: OfficialDaily }
  | { kind: 'too-many-submissions'; attempt: OfficialDaily };

export type Replay = (run: DailyRun, claim: DailyClaim | null) => Promise<RunVerdict>;

/**
 * Verifies and stores the result of the caller's attempt for `body.date`. The attempt must have been started and
 * still be open. A run the replay refuses closes the attempt as `rejected`: there is no second try.
 */
export async function submitDailyAttempt(
  db: Db,
  userId: string,
  body: SubmitBody,
  now: Date = new Date(),
  replay: Replay = replayDailyRun,
): Promise<SubmitOutcome> {
  await expireStaleAttempts(db, now);
  const claimed = await db.query(
    `UPDATE daily_attempt SET submissions = submissions + 1
     WHERE user_id = $1 AND date = $2::date AND status = 'in_progress' AND submissions < $3
     RETURNING ${ATTEMPT_COLUMNS}`,
    [userId, body.date, MAX_SUBMISSIONS],
  );
  if (!claimed.rows[0]) {
    const existing = await getAttempt(db, userId, body.date);
    if (!existing) return { kind: 'no-attempt' };
    if (existing.status !== 'in_progress') return { kind: 'closed', attempt: existing };
    return { kind: 'too-many-submissions', attempt: existing };
  }
  const attempt = toAttempt(claimed.rows[0]);
  const choicesJson = JSON.stringify(body.choices);

  const rejectWith = async (reason: RejectReason | 'lead-mismatch', detail: string): Promise<SubmitOutcome> => {
    const res = await db.query(
      `UPDATE daily_attempt SET status = 'rejected', reject_reason = $3, choices = $4::jsonb, forfeited = $5, finished_at = $6
       WHERE user_id = $1 AND date = $2::date AND status = 'in_progress' RETURNING ${ATTEMPT_COLUMNS}`,
      [userId, body.date, `${reason}: ${detail}`.slice(0, 500), choicesJson, body.forfeited, now.toISOString()],
    );
    if (!res.rows[0]) return closedOutcome(db, userId, body.date);
    return { kind: 'rejected', attempt: toAttempt(res.rows[0]), reason, detail };
  };

  if (body.lead !== attempt.lead) {
    return rejectWith('lead-mismatch', `The attempt started with lead ${attempt.lead + 1}, the submission says ${body.lead + 1}.`);
  }

  const verdict = await replay({ date: body.date, lead: attempt.lead, choices: body.choices, forfeited: body.forfeited }, body.claim);
  if (!verdict.ok) return rejectWith(verdict.reason, verdict.detail);

  const status = verdict.won ? 'won' : 'lost';
  const result = { ...verdict.result, finishedAt: now.toISOString() };
  const stored = await db.transaction(async (tx) => {
    const res = await tx.query(
      `UPDATE daily_attempt SET status = $3, forfeited = $4, turns = $5, pokemon_left = $6, opponent_left = $7,
         choices = $8::jsonb, result = $9::jsonb, finished_at = $10
       WHERE user_id = $1 AND date = $2::date AND status = 'in_progress' RETURNING ${ATTEMPT_COLUMNS}`,
      [userId, body.date, status, body.forfeited, verdict.turns, verdict.pokemonLeft, verdict.opponentLeft, choicesJson,
        JSON.stringify(result), now.toISOString()],
    );
    if (!res.rows[0]) return null;
    await tx.query('INSERT INTO player_stats (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
    await tx.query(
      `UPDATE player_stats SET total_battles = total_battles + 1, wins = wins + $2, losses = losses + $3,
         trainers_defeated = CASE WHEN $4::text IS NULL THEN trainers_defeated
           ELSE jsonb_set(trainers_defeated, ARRAY[$4::text], to_jsonb(COALESCE((trainers_defeated ->> $4::text)::int, 0) + 1)) END,
         updated_at = now()
       WHERE user_id = $1`,
      [userId, verdict.won ? 1 : 0, verdict.won ? 0 : 1, verdict.won ? verdict.trainerId : null],
    );
    await tx.query(
      `INSERT INTO battle_history (user_id, event_id, source, mode, won, result, finished_at)
       VALUES ($1, $2, 'verified', 'daily', $3, $4::jsonb, $5) ON CONFLICT (user_id, event_id) DO NOTHING`,
      [userId, `daily:${body.date}`, verdict.won, JSON.stringify(result), now.toISOString()],
    );
    return toAttempt(res.rows[0]);
  });
  if (!stored) return closedOutcome(db, userId, body.date);
  return { kind: 'verified', attempt: stored, standing: await dailyStanding(db, body.date, userId) };
}

async function closedOutcome(db: Queryable, userId: string, date: string): Promise<SubmitOutcome> {
  const existing = await getAttempt(db, userId, date);
  return existing ? { kind: 'closed', attempt: existing } : { kind: 'no-attempt' };
}

/**
 * Ordering of the Daily leaderboard: wins first, then fewest turns, then most Pokémon left. Among losses, a
 * forfeit ranks after every loss that was fought to the end (otherwise a turn-1 forfeit would top the losses).
 */
export const DAILY_RANK_ORDER = "(status = 'won') DESC, forfeited ASC, turns ASC, pokemon_left DESC";

/** The player's rank on a date's board (ties share a rank) and how many players finished. */
export async function dailyStanding(db: Queryable, date: string, userId: string): Promise<DailyStanding> {
  const res = await db.query<{ rank: unknown; players: unknown }>(
    `WITH board AS (
       SELECT user_id, rank() OVER (ORDER BY ${DAILY_RANK_ORDER}) AS rank
       FROM daily_attempt WHERE date = $1::date AND status IN ('won', 'lost')
     )
     SELECT (SELECT rank FROM board WHERE user_id = $2)::int AS rank, (SELECT count(*) FROM board)::int AS players`,
    [date, userId],
  );
  const row = res.rows[0];
  return { rank: toInt(row?.rank), players: toInt(row?.players) };
}
