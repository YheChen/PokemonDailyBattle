/**
 * Test helper: plays a Daily the way the browser does (same setup builder, real engine, real opponent AI unless
 * another agent is given) with a seeded random player, and returns what the client would submit.
 */
import { PRNG } from '@pkmn/sim';
import { buildBattleResult } from '@/components/battle/displayState';
import { createOpponentAI } from '@/lib/ai';
import { createBattleSession } from '@/lib/battle';
import type { BattleResult, BattleSession, OpponentAgent, PlayerRequest } from '@/lib/battle/types';
import {
  buildDailySetup,
  dailyInfoFor,
  dailyTeamSets,
  dailyTrainer,
  inputLogForfeited,
  playerChoicesFromInputLog,
} from '@/lib/game/dailyBattle';

export function legalPlayerChoices(req: PlayerRequest | null): string[] {
  if (!req || req.kind === 'wait') return [];
  const switches = req.team
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => !p.active && !p.fainted)
    .map(({ i }) => `switch ${i + 1}`);
  if (req.kind === 'switch') return switches.length ? switches : ['pass'];
  const moves = req.active.moves
    .map((m, i) => ({ m, i }))
    .filter(({ m }) => !m.disabled)
    .map(({ i }) => `move ${i + 1}`);
  const choices = moves.length ? moves : ['move 1'];
  if (!req.active.trapped) choices.push(...switches);
  return choices;
}

export interface PlayedDaily {
  date: string;
  lead: number;
  /** The p1 choices as the engine recorded them: what the browser submits. */
  choices: string[];
  /** The same choices as they were typed ("move 2", "switch 3"). */
  rawChoices: string[];
  forfeited: boolean;
  result: BattleResult;
  inputLog: string[];
}

export interface PlayOptions {
  lead?: number;
  name?: string;
  /** Seed of the random player (not of the battle: the battle seed is the Daily's). */
  seed?: string;
  /** Opponent override, to simulate a client that forged the opponent's moves. */
  opponent?: OpponentAgent;
  /** Forfeit after this many accepted player choices. */
  forfeitAfter?: number;
}

export async function startDailySession(date: string, lead: number, name: string, opponent?: OpponentAgent) {
  const info = dailyInfoFor(date);
  const trainer = dailyTrainer(info);
  const setup = buildDailySetup({ info, trainer, teamSets: await dailyTeamSets(info), lead, playerName: name, saveKey: `daily-${date}` });
  const session = await createBattleSession(setup.config, { ai: opponent ?? createOpponentAI(setup.config.opponent.difficulty) });
  session.start();
  return { session, setup };
}

/** Submits a random legal choice (retrying the others if the engine refuses one). */
export function submitRandom(session: BattleSession, prng: PRNG): string {
  const order = legalPlayerChoices(session.request());
  prng.shuffle(order);
  for (const choice of order) {
    if (session.submit(choice).ok) return choice;
  }
  throw new Error(`every legal choice was refused: ${JSON.stringify(order)}`);
}

export async function playDaily(date: string, opts: PlayOptions = {}): Promise<PlayedDaily> {
  const lead = opts.lead ?? 0;
  const { session, setup } = await startDailySession(date, lead, opts.name ?? 'Ash', opts.opponent);
  const prng = new PRNG((opts.seed ?? '1,2,3,4') as never);
  let accepted = 0;
  let forfeited = false;
  const rawChoices: string[] = [];
  while (!session.ended) {
    if (accepted > 2000) throw new Error('battle did not end');
    if (opts.forfeitAfter !== undefined && accepted >= opts.forfeitAfter) {
      session.forfeit();
      forfeited = true;
      break;
    }
    rawChoices.push(submitRandom(session, prng));
    accepted++;
  }
  const inputLog = session.serialize().inputLog;
  return {
    date,
    lead,
    choices: playerChoicesFromInputLog(inputLog),
    rawChoices,
    forfeited: inputLogForfeited(inputLog),
    result: buildBattleResult(session.snapshot(), setup, { forfeited }),
    inputLog,
  };
}

/**
 * The genuine choices with the one at `index` replaced by a different legal choice (a move for a switch or a switch
 * for a move), or null when there is no alternative at that point.
 */
export async function tamperedAt(played: PlayedDaily, index: number): Promise<string[] | null> {
  const { session } = await startDailySession(played.date, played.lead, 'Ash');
  for (let i = 0; i < index; i++) {
    if (!session.submit(played.choices[i]).ok) throw new Error(`genuine choice ${i} refused`);
  }
  const original = played.choices[index];
  const alternative = legalPlayerChoices(session.request()).find((c) => c.split(' ')[0] !== original.split(' ')[0]);
  if (!alternative) return null;
  return played.choices.map((c, i) => (i === index ? alternative : c));
}
