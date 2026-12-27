/**
 * The Daily battle setup, built the same way in the browser (the player's battle) and on the server
 * (verification replay). Everything that decides the battle lives here so the two can never drift:
 * the team (from the day's team seed), the lead, the trainer and AI tier, the level, the format and the seed.
 */
import type { PokemonSet } from '@pkmn/sim';
import type { Trainer } from '@/data/trainers/types';
import { getTrainer } from '@/data/trainers';
import type { BattleSetup } from '@/lib/battle/types';
import { generateTeam, reorderLead, toSets } from '@/lib/teams';
import { seedFromString } from '@/lib/util/seed';
import { getDailyInfo, type DailyInfo } from './daily';
import { buildBattleSetup } from './results';

/** Number of Pokémon in every Daily team (the lead index is 0 … DAILY_TEAM_SIZE - 1). */
export const DAILY_TEAM_SIZE = 6;

/** The day's six Pokémon in generated order (before the lead is moved to the front). */
export async function dailyTeamSets(info: DailyInfo): Promise<PokemonSet[]> {
  return toSets(await generateTeam(info.settings, info.teamSeed));
}

export interface DailySetupInput {
  info: DailyInfo;
  trainer: Trainer;
  /** The day's team in generated order (see `dailyTeamSets`). */
  teamSets: PokemonSet[];
  /** Index (in generated order) of the Pokémon sent out first. */
  lead: number;
  playerName: string;
  /** Refresh-resume key; null never persists (the server replay). */
  saveKey: string | null;
}

/** The `BattleSetup` of a Daily attempt. The player's name is cosmetic: it never changes the battle. */
export function buildDailySetup(input: DailySetupInput): BattleSetup {
  return buildBattleSetup({
    mode: 'daily',
    saveKey: input.saveKey,
    trainer: input.trainer,
    playerName: input.playerName,
    playerTeam: reorderLead(input.teamSets, input.lead),
    level: input.info.settings.level,
    difficulty: 'trainer',
    seed: seedFromString(input.info.battleSeed),
  });
}

/** The trainer of a Daily date (throws when the rotation names an unknown trainer, which the tests rule out). */
export function dailyTrainer(info: DailyInfo): Trainer {
  const trainer = getTrainer(info.trainerId);
  if (!trainer) throw new Error(`Unknown daily trainer: ${info.trainerId}`);
  return trainer;
}

/** True for a well-formed YYYY-MM-DD date that exists on the calendar. */
export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/**
 * The player's own choices from a Showdown input log, as the engine recorded them (">p1 move gigadrain" →
 * "move gigadrain"). Opponent lines and setup lines are dropped: the server never trusts them.
 */
export function playerChoicesFromInputLog(inputLog: readonly string[]): string[] {
  return inputLog.filter((l) => l.startsWith('>p1 ')).map((l) => l.slice(4).trim());
}

/** True when an input log ends in the player's forfeit (">forcewin p2"). */
export function inputLogForfeited(inputLog: readonly string[]): boolean {
  return inputLog.some((l) => l.trim() === '>forcewin p2');
}

/** The Daily info for a date key (validated). */
export function dailyInfoFor(date: string): DailyInfo {
  if (!isDateKey(date)) throw new Error(`Invalid date: ${date}`);
  return getDailyInfo(date);
}
