/**
 * Leaderboards, computed from verified official attempts only (never from browser-reported results).
 * Daily board: wins first, then fewest turns, then most Pokémon left (forfeits after fought-out losses).
 * Streak board: longest run of consecutive UTC days with a verified Daily win, then the current run.
 */
import type { Queryable } from './db';
import { DAILY_RANK_ORDER } from './daily/attempts';
import { toInt, toIso } from './rows';

export interface DailyBoardRow {
  rank: number;
  displayName: string;
  won: boolean;
  forfeited: boolean;
  turns: number;
  pokemonLeft: number;
  finishedAt: string;
  isViewer: boolean;
}

export interface DailyBoard {
  date: string;
  /** Players with a finished official attempt on this date. */
  players: number;
  wins: number;
  rows: DailyBoardRow[];
  /** The viewer's own row when it falls outside `rows`. */
  viewer: DailyBoardRow | null;
}

export async function getDailyBoard(db: Queryable, date: string, viewerId: string | null, limit = 100): Promise<DailyBoard> {
  const res = await db.query(
    `WITH board AS (
       SELECT a.user_id, p.display_name, a.status, a.forfeited, a.turns, a.pokemon_left, a.finished_at,
              rank() OVER (ORDER BY ${DAILY_RANK_ORDER}) AS rank,
              row_number() OVER (ORDER BY ${DAILY_RANK_ORDER}, a.finished_at ASC, a.user_id ASC) AS pos
       FROM daily_attempt a JOIN player_profile p ON p.user_id = a.user_id
       WHERE a.date = $1::date AND a.status IN ('won', 'lost')
     )
     SELECT board.*, (SELECT count(*) FROM board)::int AS players, (SELECT count(*) FROM board WHERE status = 'won')::int AS wins
     FROM board WHERE pos <= $3 OR user_id = $2 ORDER BY pos`,
    [date, viewerId ?? '', limit],
  );
  const toRow = (r: Record<string, unknown>): DailyBoardRow & { pos: number } => ({
    rank: toInt(r.rank),
    pos: toInt(r.pos),
    displayName: String(r.display_name),
    won: r.status === 'won',
    forfeited: r.forfeited === true,
    turns: toInt(r.turns),
    pokemonLeft: toInt(r.pokemon_left),
    finishedAt: toIso(r.finished_at),
    isViewer: !!viewerId && r.user_id === viewerId,
  });
  const all = res.rows.map(toRow);
  const strip = (row: DailyBoardRow & { pos: number }): DailyBoardRow => {
    const { pos, ...rest } = row;
    void pos;
    return rest;
  };
  const top = all.filter((r) => r.pos <= limit).map(strip);
  const viewerRow = all.find((r) => r.isViewer && r.pos > limit);
  return {
    date,
    players: toInt(res.rows[0]?.players),
    wins: toInt(res.rows[0]?.wins),
    rows: top,
    viewer: viewerRow ? strip(viewerRow) : null,
  };
}

export interface StreakRow {
  rank: number;
  displayName: string;
  longest: number;
  /** The run still alive (its last win is the player's last finished Daily, dated today or yesterday). */
  current: number;
  isViewer: boolean;
}

export async function getStreakBoard(db: Queryable, today: string, viewerId: string | null, limit = 50): Promise<StreakRow[]> {
  const res = await db.query(
    `WITH finished AS (
       SELECT user_id, date, status = 'won' AS won FROM daily_attempt WHERE status <> 'in_progress'
     ), wins AS (
       SELECT user_id, date, date - (row_number() OVER (PARTITION BY user_id ORDER BY date))::int AS grp FROM finished WHERE won
     ), runs AS (
       SELECT user_id, count(*)::int AS len, max(date) AS last_win FROM wins GROUP BY user_id, grp
     ), last_finished AS (
       SELECT user_id, max(date) AS last_date FROM finished GROUP BY user_id
     ), per_user AS (
       SELECT r.user_id, max(r.len) AS longest,
              max(CASE WHEN r.last_win = l.last_date AND l.last_date >= $1::date - 1 THEN r.len ELSE 0 END) AS current
       FROM runs r JOIN last_finished l ON l.user_id = r.user_id GROUP BY r.user_id
     )
     SELECT u.user_id, p.display_name, u.longest, u.current, rank() OVER (ORDER BY u.longest DESC, u.current DESC) AS rank
     FROM per_user u JOIN player_profile p ON p.user_id = u.user_id
     ORDER BY u.longest DESC, u.current DESC, p.display_name ASC LIMIT $2`,
    [today, limit],
  );
  return res.rows.map((r) => ({
    rank: toInt(r.rank),
    displayName: String(r.display_name),
    longest: toInt(r.longest),
    current: toInt(r.current),
    isViewer: !!viewerId && r.user_id === viewerId,
  }));
}
