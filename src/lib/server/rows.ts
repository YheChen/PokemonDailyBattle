/** Row → value helpers shared by the server modules (node-postgres and PGlite return the same JS types). */
import type { AttemptStatus, OfficialDaily } from '@/lib/account/types';
import type { BattleResult } from '@/lib/battle/types';

export function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return new Date(value).toISOString();
  return new Date(0).toISOString();
}

export function toIsoOrNull(value: unknown): string | null {
  return value == null ? null : toIso(value);
}

export function toInt(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

export function toIntOrNull(value: unknown): number | null {
  return value == null ? null : toInt(value);
}

export function parseJson<T>(value: unknown): T | null {
  if (value == null) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value as T;
}

/** Columns selected for an attempt (dates as text so no driver turns them into local-time Dates). */
export const ATTEMPT_COLUMNS =
  'date::text AS date, trainer_id, lead, status, forfeited, turns, pokemon_left, result, reject_reason, started_at, finished_at';

export function toAttempt(row: Record<string, unknown>): OfficialDaily {
  return {
    date: String(row.date),
    trainerId: String(row.trainer_id),
    lead: toInt(row.lead),
    status: String(row.status) as AttemptStatus,
    forfeited: row.forfeited === true,
    turns: toIntOrNull(row.turns),
    pokemonLeft: toIntOrNull(row.pokemon_left),
    result: parseJson<BattleResult>(row.result),
    rejectReason: row.reject_reason == null ? null : String(row.reject_reason),
    startedAt: toIso(row.started_at),
    finishedAt: toIsoOrNull(row.finished_at),
  };
}
