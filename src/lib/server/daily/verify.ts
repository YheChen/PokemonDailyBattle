/**
 * Server-side verification of a Daily attempt.
 *
 * The client sends only the date, its lead and its own (p1) choices. The server rebuilds the day's team, the
 * trainer's team and the battle seed exactly as the browser did (`buildDailySetup`), then replays the p1
 * choices one by one while the real opponent AI picks every p2 move. Nothing the client says about the
 * opponent is used. The run is accepted only when every choice is legal at the moment it is played, the
 * battle ends on the last choice (or by the declared forfeit) and the outcome matches what the client claims.
 */
import type { PokemonSet } from '@pkmn/sim';
import type { BattleResult } from '@/lib/battle/types';
import { buildBattleResult } from '@/components/battle/displayState';
import { buildDailySetup, dailyInfoFor, dailyTeamSets, dailyTrainer } from '@/lib/game/dailyBattle';
import type { DailyInfo } from '@/lib/game/daily';

export interface DailyRun {
  /** UTC date key of the Daily (YYYY-MM-DD). */
  date: string;
  /** Index (in generated team order) of the lead. */
  lead: number;
  /** The player's choices in order: "move 2", "move 1 mega", "switch 3", … */
  choices: string[];
  /** The player gave up after the last choice. */
  forfeited: boolean;
}

/** What the client says happened; any field it sends must match the replay. */
export interface DailyClaim {
  won: boolean;
  turns?: number;
  pokemonLeft?: number;
}

export type RejectReason = 'choice-refused' | 'extra-choices' | 'not-ended' | 'forfeit-after-end' | 'result-mismatch';

export interface VerifiedRun {
  ok: true;
  result: BattleResult;
  won: boolean;
  turns: number;
  pokemonLeft: number;
  opponentLeft: number;
  trainerId: string;
  /** Wall-clock time of the replay (team generation included on a cold cache). */
  ms: number;
}

export interface RejectedRun {
  ok: false;
  reason: RejectReason;
  detail: string;
  /** Index of the offending choice, when there is one. */
  index?: number;
  ms: number;
}

export type RunVerdict = VerifiedRun | RejectedRun;

/** Generated teams for the last few dates (team generation is the slow part of a cold replay). */
const TEAM_CACHE_SIZE = 4;
const teamCache = new Map<string, Promise<PokemonSet[]>>();

function cachedTeam(info: DailyInfo): Promise<PokemonSet[]> {
  let team = teamCache.get(info.date);
  if (!team) {
    team = dailyTeamSets(info);
    teamCache.set(info.date, team);
    team.catch(() => teamCache.delete(info.date));
    while (teamCache.size > TEAM_CACHE_SIZE) teamCache.delete(teamCache.keys().next().value as string);
  }
  return team;
}

/** Replays a Daily run with the real engine and AI. Never throws for a bad run: it returns a rejection. */
export async function replayDailyRun(run: DailyRun, claim: DailyClaim | null = null): Promise<RunVerdict> {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  const reject = (reason: RejectReason, detail: string, index?: number): RejectedRun => ({ ok: false, reason, detail, index, ms: ms() });

  const info = dailyInfoFor(run.date);
  const trainer = dailyTrainer(info);
  const teamSets = await cachedTeam(info);
  const setup = buildDailySetup({ info, trainer, teamSets, lead: run.lead, playerName: 'Player', saveKey: null });

  const [{ createBattleSession }, { createOpponentAI }] = await Promise.all([import('@/lib/battle'), import('@/lib/ai')]);
  const session = await createBattleSession(setup.config, { ai: createOpponentAI(setup.config.opponent.difficulty) });
  session.start();

  for (let i = 0; i < run.choices.length; i++) {
    if (session.ended) {
      return reject('extra-choices', `The battle ended after choice ${i}, but ${run.choices.length - i} more were sent.`, i);
    }
    const res = session.submit(run.choices[i]);
    if (!res.ok) return reject('choice-refused', `Choice ${i + 1} ("${run.choices[i]}") was refused: ${res.error}`, i);
  }

  if (run.forfeited) {
    if (session.ended) return reject('forfeit-after-end', 'A forfeit was declared after the battle had already ended.');
    session.forfeit();
  }
  if (!session.ended) return reject('not-ended', `The battle is still going after ${run.choices.length} choices.`);

  const result = buildBattleResult(session.snapshot(), setup, { forfeited: run.forfeited });
  const verdict: VerifiedRun = {
    ok: true,
    result,
    won: result.won,
    turns: result.turns,
    pokemonLeft: result.playerRemaining,
    opponentLeft: result.opponentRemaining,
    trainerId: trainer.id,
    ms: ms(),
  };

  if (claim) {
    const mismatches: string[] = [];
    if (claim.won !== verdict.won) mismatches.push(`claimed ${claim.won ? 'a win' : 'a loss'}, replay ${verdict.won ? 'won' : 'lost'}`);
    if (claim.turns !== undefined && claim.turns !== verdict.turns) mismatches.push(`claimed ${claim.turns} turns, replay took ${verdict.turns}`);
    if (claim.pokemonLeft !== undefined && claim.pokemonLeft !== verdict.pokemonLeft) {
      mismatches.push(`claimed ${claim.pokemonLeft} Pokémon left, replay left ${verdict.pokemonLeft}`);
    }
    if (mismatches.length) return reject('result-mismatch', `The replay does not match the claimed result: ${mismatches.join('; ')}.`);
  }
  return verdict;
}
