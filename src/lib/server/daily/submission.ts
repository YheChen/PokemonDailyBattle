/**
 * Strict parsing of the Daily start/submit request bodies. Anything that is not exactly the documented shape is
 * refused before the engine runs: unknown fields (an `inputLog`, opponent lines…), choices outside the p1
 * grammar the battle UI produces, out-of-range leads and malformed dates.
 */
import { DAILY_TEAM_SIZE, isDateKey } from '@/lib/game/dailyBattle';
import type { DailyClaim, DailyRun } from './verify';

/** Showdown's endless-battle clause stops a battle at turn 1000; a few switches per turn fit well inside this. */
export const MAX_CHOICES = 1500;

/**
 * A player (p1) choice as Showdown records it in the input log: "move <move id or slot>" with an optional
 * gimmick, "switch <slot>" or "pass". Opponent lines (">p2 …", "p2 …") and anything else never match.
 */
export const CHOICE_RE = /^(?:move [a-z0-9]{1,40}(?: (?:mega|megax|megay|zmove|ultra|terastallize))?|switch [1-6]|pass)$/;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function unknownKeys(obj: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(obj).filter((k) => !allowed.includes(k));
}

function isLead(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < DAILY_TEAM_SIZE;
}

function isCount(v: unknown, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
}

export interface StartBody {
  date: string;
  lead: number;
}

export function parseStartBody(body: unknown): ParseResult<StartBody> {
  if (!isPlainObject(body)) return { ok: false, error: 'Expected a JSON object.' };
  const extra = unknownKeys(body, ['date', 'lead']);
  if (extra.length) return { ok: false, error: `Unexpected field(s): ${extra.join(', ')}.` };
  if (!isDateKey(body.date)) return { ok: false, error: 'date must be a YYYY-MM-DD date.' };
  if (!isLead(body.lead)) return { ok: false, error: `lead must be an integer from 0 to ${DAILY_TEAM_SIZE - 1}.` };
  return { ok: true, value: { date: body.date, lead: body.lead } };
}

export interface SubmitBody extends DailyRun {
  claim: DailyClaim | null;
}

export function parseSubmitBody(body: unknown): ParseResult<SubmitBody> {
  if (!isPlainObject(body)) return { ok: false, error: 'Expected a JSON object.' };
  const extra = unknownKeys(body, ['date', 'lead', 'choices', 'forfeited', 'claim']);
  if (extra.length) return { ok: false, error: `Unexpected field(s): ${extra.join(', ')}. Only the player's own choices are accepted.` };
  if (!isDateKey(body.date)) return { ok: false, error: 'date must be a YYYY-MM-DD date.' };
  if (!isLead(body.lead)) return { ok: false, error: `lead must be an integer from 0 to ${DAILY_TEAM_SIZE - 1}.` };
  if (!Array.isArray(body.choices)) return { ok: false, error: 'choices must be an array of strings.' };
  if (body.choices.length > MAX_CHOICES) return { ok: false, error: `At most ${MAX_CHOICES} choices are accepted.` };
  const choices: string[] = [];
  for (let i = 0; i < body.choices.length; i++) {
    const c = body.choices[i];
    if (typeof c !== 'string' || !CHOICE_RE.test(c)) {
      return { ok: false, error: `choices[${i}] is not a player choice (expected "move <move>", "switch <slot>" or "pass").` };
    }
    choices.push(c);
  }
  if (body.forfeited !== undefined && typeof body.forfeited !== 'boolean') return { ok: false, error: 'forfeited must be a boolean.' };

  let claim: DailyClaim | null = null;
  if (body.claim !== undefined && body.claim !== null) {
    if (!isPlainObject(body.claim)) return { ok: false, error: 'claim must be an object.' };
    const extraClaim = unknownKeys(body.claim, ['won', 'turns', 'pokemonLeft']);
    if (extraClaim.length) return { ok: false, error: `Unexpected claim field(s): ${extraClaim.join(', ')}.` };
    const { won, turns, pokemonLeft } = body.claim;
    if (typeof won !== 'boolean') return { ok: false, error: 'claim.won must be a boolean.' };
    if (turns !== undefined && !isCount(turns, 10_000)) return { ok: false, error: 'claim.turns must be a non-negative integer.' };
    if (pokemonLeft !== undefined && !isCount(pokemonLeft, DAILY_TEAM_SIZE)) {
      return { ok: false, error: `claim.pokemonLeft must be an integer from 0 to ${DAILY_TEAM_SIZE}.` };
    }
    claim = { won, turns: turns as number | undefined, pokemonLeft: pokemonLeft as number | undefined };
  }

  return { ok: true, value: { date: body.date, lead: body.lead, choices, forfeited: body.forfeited === true, claim } };
}
