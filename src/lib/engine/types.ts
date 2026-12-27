/**
 * Contract of the engine API: the calls the engine worker answers (and the same-thread fallback runs).
 * Types only plus the method list, so the page can import it without pulling in the engine itself.
 */
import type {
  BattleConfig, BattleSnapshot, Difficulty, SerializedBattle, SubmitResult, TurnResult,
} from '@/lib/battle/types';
import type { GeneratedTeam, TeamGenSettings } from '@/lib/teams/types';
import type { RpcMethod } from './rpc';

/** How the opponent agent of a battle is built inside the engine. */
export interface AgentSpec {
  difficulty: Difficulty;
  /** Daily replay is only valid against the generated trainer AI. */
  requireTrainerAI?: boolean;
}

/** A battle living inside the engine, as returned by `createBattle` / `restoreBattle`. */
export interface BattleHandle {
  /** Engine-local id; pass it to the other battle calls. */
  id: number;
  /** The effective config: the seed is filled in when the setup had none. */
  config: BattleConfig;
  /** State before `startBattle` (the intro shows the parties from it). */
  snapshot: BattleSnapshot;
  /** The battle serialized right away, so it can be saved before anything is shown. */
  save: SerializedBattle;
}

/** A call that may advance the battle returns the result and the save to write before showing it. */
export interface TurnUpdate {
  result: TurnResult;
  save: SerializedBattle;
}

export interface SubmitUpdate {
  result: SubmitResult;
  /** `null` when the choice was refused (nothing changed, nothing to save). */
  save: SerializedBattle | null;
}

/**
 * Everything the engine can do. Battle calls mirror `BattleSession` (src/lib/battle/types.ts); the engine
 * keeps the sessions and the opponent agents, the page keeps only ids and plain data.
 */
export interface EngineApi {
  /** Health check used while booting the worker. */
  ping(): 'pong';
  createBattle(config: BattleConfig, agent: AgentSpec): Promise<BattleHandle>;
  /** Rebuilds a saved battle by replaying its input log. Rejects with `replay-diverged` when it cannot. */
  restoreBattle(saved: SerializedBattle, agent: AgentSpec): Promise<BattleHandle>;
  startBattle(id: number): TurnUpdate;
  submitChoice(id: number, choice: string): SubmitUpdate;
  forfeitBattle(id: number): TurnUpdate;
  serializeBattle(id: number): SerializedBattle;
  /** Forgets a battle. Returns false when it was not known. */
  disposeBattle(id: number): boolean;
  generateTeam(settings: TeamGenSettings, seed: string): Promise<GeneratedTeam>;
}

/** Every callable method of `EngineApi` (the RPC builds the remote from this list). */
export const ENGINE_METHODS = [
  'ping',
  'createBattle',
  'restoreBattle',
  'startBattle',
  'submitChoice',
  'forfeitBattle',
  'serializeBattle',
  'disposeBattle',
  'generateTeam',
] as const satisfies readonly RpcMethod<EngineApi>[];

/** Compile-time check that the list above names every method. */
type MissingMethods = Exclude<RpcMethod<EngineApi>, (typeof ENGINE_METHODS)[number]>;
export const ENGINE_METHODS_COMPLETE: [MissingMethods] extends [never] ? true : MissingMethods = true;
