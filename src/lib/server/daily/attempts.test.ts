import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BattleResult } from '@/lib/battle/types';
import { getDailyBoard, getStreakBoard } from '../leaderboard';
import { computeStreaks, ensurePlayer, getPlayerStats } from '../players';
import { createTestDb, insertTestUser, type TestDb } from '../testing/pglite';
import { playDaily, type PlayedDaily } from '../testing/dailyRun';
import { startDailyAttempt, submitDailyAttempt, type Replay } from './attempts';
import type { SubmitBody } from './submission';

const DATE = '2026-12-18';
const NOON = new Date(`${DATE}T12:00:00Z`);

let db: TestDb;
let genuine: PlayedDaily;
let userSeq = 0;

async function newUser(): Promise<string> {
  return insertTestUser(db, `user-${++userSeq}`);
}

function bodyOf(p: PlayedDaily, over: Partial<SubmitBody> = {}): SubmitBody {
  return {
    date: p.date,
    lead: p.lead,
    choices: p.choices,
    forfeited: p.forfeited,
    claim: { won: p.result.won, turns: p.result.turns, pokemonLeft: p.result.playerRemaining },
    ...over,
  };
}

/** A replay stub that "verifies" any run with the given outcome (for ranking tests that need wins). */
function fakeReplay(won: boolean, turns: number, pokemonLeft: number, forfeited = false): Replay {
  const result: BattleResult = {
    won,
    forfeited,
    turns,
    playerRemaining: pokemonLeft,
    opponentRemaining: won ? 0 : 2,
    playerTeamStatus: [],
    opponentTeamStatus: [],
    trainerId: 'cynthia',
    mode: 'daily',
    finishedAt: NOON.toISOString(),
  };
  return async () => ({ ok: true, result, won, turns, pokemonLeft, opponentLeft: result.opponentRemaining, trainerId: 'cynthia', ms: 1 });
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const res = await db.query<{ n: number }>(sql, params);
  return Number(res.rows[0]?.n ?? 0);
}

beforeAll(async () => {
  [db, genuine] = await Promise.all([createTestDb(), playDaily(DATE, { lead: 2, seed: '11,22,33,44' })]);
});

afterAll(async () => {
  await db?.close();
});

describe('one official attempt per account per UTC date', () => {
  it('registers the attempt once; starting again returns the same attempt', async () => {
    const user = await newUser();
    const first = await startDailyAttempt(db, user, { date: DATE, lead: 2 }, NOON);
    expect(first).toMatchObject({ kind: 'started', attempt: { date: DATE, lead: 2, status: 'in_progress' } });
    const again = await startDailyAttempt(db, user, { date: DATE, lead: 4 }, NOON);
    expect(again).toMatchObject({ kind: 'existing', attempt: { lead: 2, status: 'in_progress' } });
    expect(await count('SELECT count(*)::int AS n FROM daily_attempt WHERE user_id = $1', [user])).toBe(1);
  });

  it('is enforced by the database itself: a second row for the same user and date is refused', async () => {
    const user = await newUser();
    await startDailyAttempt(db, user, { date: DATE, lead: 0 }, NOON);
    await expect(
      db.query("INSERT INTO daily_attempt (user_id, date, trainer_id, lead) VALUES ($1, $2::date, 'cynthia', 1)", [user, DATE]),
    ).rejects.toThrow(/duplicate key|unique/i);
  });

  it("only starts today's Daily (UTC)", async () => {
    const user = await newUser();
    expect(await startDailyAttempt(db, user, { date: '2026-12-19', lead: 0 }, NOON)).toEqual({ kind: 'wrong-date', today: DATE });
    expect(await startDailyAttempt(db, user, { date: '2026-12-17', lead: 0 }, NOON)).toEqual({ kind: 'wrong-date', today: DATE });
  });

  it('verifies a genuine run once; every later submission is refused', async () => {
    const user = await newUser();
    await startDailyAttempt(db, user, { date: DATE, lead: 2 }, NOON);
    const verified = await submitDailyAttempt(db, user, bodyOf(genuine), NOON);
    expect(verified).toMatchObject({
      kind: 'verified',
      attempt: { status: genuine.result.won ? 'won' : 'lost', turns: genuine.result.turns, pokemonLeft: genuine.result.playerRemaining },
    });
    const stats = await getPlayerStats(db, user);
    expect(stats).toMatchObject({ totalBattles: 1, wins: genuine.result.won ? 1 : 0, losses: genuine.result.won ? 0 : 1 });
    expect(stats.history).toHaveLength(1);

    expect(await submitDailyAttempt(db, user, bodyOf(genuine), NOON)).toMatchObject({ kind: 'closed' });
    expect((await getPlayerStats(db, user)).totalBattles).toBe(1);
  });

  it('lets only one of two simultaneous submissions through', async () => {
    const user = await newUser();
    await startDailyAttempt(db, user, { date: DATE, lead: 2 }, NOON);
    const outcomes = await Promise.all([
      submitDailyAttempt(db, user, bodyOf(genuine), NOON),
      submitDailyAttempt(db, user, bodyOf(genuine), NOON),
    ]);
    expect(outcomes.filter((o) => o.kind === 'verified')).toHaveLength(1);
    expect(outcomes.filter((o) => o.kind === 'closed')).toHaveLength(1);
    expect((await getPlayerStats(db, user)).totalBattles).toBe(1);
  });

  it('closes the attempt for good when a tampered run is rejected', async () => {
    const user = await newUser();
    await startDailyAttempt(db, user, { date: DATE, lead: 2 }, NOON);
    const tampered = bodyOf(genuine, { choices: genuine.choices.slice(0, -1) });
    expect(await submitDailyAttempt(db, user, tampered, NOON)).toMatchObject({ kind: 'rejected', reason: 'not-ended', attempt: { status: 'rejected' } });
    expect(await submitDailyAttempt(db, user, bodyOf(genuine), NOON)).toMatchObject({ kind: 'closed', attempt: { status: 'rejected' } });
    expect((await getPlayerStats(db, user)).totalBattles).toBe(0);
  });

  it('rejects a run whose lead differs from the one registered at the start', async () => {
    const user = await newUser();
    await startDailyAttempt(db, user, { date: DATE, lead: 0 }, NOON);
    expect(await submitDailyAttempt(db, user, bodyOf(genuine), NOON)).toMatchObject({ kind: 'rejected', reason: 'lead-mismatch' });
  });

  it('refuses a result for a date that was never started (wrong date)', async () => {
    const user = await newUser();
    await startDailyAttempt(db, user, { date: DATE, lead: 2 }, NOON);
    expect(await submitDailyAttempt(db, user, bodyOf(genuine, { date: '2026-12-17' }), NOON)).toEqual({ kind: 'no-attempt' });
    expect(await submitDailyAttempt(db, user, bodyOf(genuine, { date: '2026-12-19' }), NOON)).toEqual({ kind: 'no-attempt' });
  });

  it('accepts a battle that crosses midnight for two hours, then abandons it', async () => {
    const lateUser = await newUser();
    const lostUser = await newUser();
    const evening = new Date('2026-12-17T23:50:00Z');
    await startDailyAttempt(db, lateUser, { date: '2026-12-17', lead: 0 }, evening);
    await startDailyAttempt(db, lostUser, { date: '2026-12-17', lead: 0 }, evening);
    const run = { date: '2026-12-17', lead: 0, choices: ['move 1'], forfeited: false, claim: null };
    const ok = await submitDailyAttempt(db, lateUser, run, new Date('2026-12-18T01:30:00Z'), fakeReplay(true, 9, 4));
    expect(ok).toMatchObject({ kind: 'verified' });
    const late = await submitDailyAttempt(db, lostUser, run, new Date('2026-12-18T02:30:00Z'), fakeReplay(true, 9, 4));
    expect(late).toMatchObject({ kind: 'closed', attempt: { status: 'abandoned' } });
  });
});

describe('leaderboards', () => {
  const BOARD_DATE = '2026-12-10';
  const at = new Date(`${BOARD_DATE}T12:00:00Z`);

  async function finish(won: boolean, turns: number, left: number, forfeited = false): Promise<string> {
    const user = await newUser();
    await db.query('UPDATE player_profile SET display_name = $2 WHERE user_id = $1', [user, `P${userSeq}`]);
    await startDailyAttempt(db, user, { date: BOARD_DATE, lead: 0 }, at);
    await submitDailyAttempt(db, user, { date: BOARD_DATE, lead: 0, choices: [], forfeited, claim: null }, at, fakeReplay(won, turns, left, forfeited));
    return user;
  }

  it('ranks wins first, then fewest turns, then most Pokémon left; forfeits after fought-out losses', async () => {
    const slowWin = await finish(true, 20, 6);
    const fastWinFew = await finish(true, 12, 2);
    const fastWinMany = await finish(true, 12, 5);
    const forfeit = await finish(false, 2, 6, true);
    const loss = await finish(false, 30, 0);
    const pending = await newUser();
    await startDailyAttempt(db, pending, { date: BOARD_DATE, lead: 0 }, at);

    const board = await getDailyBoard(db, BOARD_DATE, loss);
    const order = [fastWinMany, fastWinFew, slowWin, loss, forfeit];
    const names = await Promise.all(order.map(async (u) => (await db.query('SELECT display_name FROM player_profile WHERE user_id = $1', [u])).rows[0].display_name));
    expect(board.rows.map((r) => r.displayName)).toEqual(names);
    expect(board.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(board).toMatchObject({ players: 5, wins: 3 });
    expect(board.rows.find((r) => r.isViewer)?.displayName).toBe(names[3]);
  });

  it('ranks all-time streaks of verified Daily wins', async () => {
    const steady = await newUser();
    const broken = await newUser();
    await Promise.all([ensurePlayer(db, steady), ensurePlayer(db, broken)]);
    const rows: [string, string, string][] = [
      [steady, '2026-11-01', 'won'], [steady, '2026-11-02', 'won'], [steady, '2026-11-03', 'won'],
      [broken, '2026-11-01', 'won'], [broken, '2026-11-02', 'won'], [broken, '2026-11-03', 'won'], [broken, '2026-11-04', 'won'],
      [broken, '2026-11-05', 'abandoned'], [broken, '2026-11-06', 'won'],
    ];
    for (const [user, date, status] of rows) {
      await db.query(
        `INSERT INTO daily_attempt (user_id, date, trainer_id, lead, status, turns, pokemon_left, result, finished_at)
         VALUES ($1, $2::date, 'cynthia', 0, $3, 10, 3, '{}'::jsonb, now())`,
        [user, date, status],
      );
    }
    const board = await getStreakBoard(db, '2026-11-07', steady);
    const top = board.filter((r) => r.longest >= 3);
    expect(top[0]).toMatchObject({ longest: 4, current: 1 });
    expect(top.find((r) => r.isViewer)).toMatchObject({ longest: 3, current: 0 });
  });

  it('computes streaks the same way for the stats page', () => {
    expect(
      computeStreaks([
        { date: '2026-11-01', status: 'won' },
        { date: '2026-11-02', status: 'won' },
        { date: '2026-11-04', status: 'won' },
        { date: '2026-11-05', status: 'won' },
        { date: '2026-11-06', status: 'won' },
      ]),
    ).toEqual({ current: 3, longest: 3, lastDate: '2026-11-06' });
    expect(
      computeStreaks([
        { date: '2026-11-01', status: 'won' },
        { date: '2026-11-02', status: 'rejected' },
      ]),
    ).toEqual({ current: 0, longest: 1, lastDate: '2026-11-02' });
  });
});
