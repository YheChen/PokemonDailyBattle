/**
 * A battle running in the engine (worker or main thread), seen from the page: the asynchronous twin of
 * `BattleSession`. Calls that may advance the battle resolve with the save to write before the result is
 * shown, so "save after every submit" stays one step.
 */
import type { BattleConfig, BattleSnapshot, Difficulty, SerializedBattle } from '@/lib/battle/types';
import { getEngine, type Engine } from './client';
import type { BattleHandle, SubmitUpdate, TurnUpdate } from './types';

export class EngineBattle {
  private disposed = false;

  private constructor(
    private readonly engine: Engine,
    private readonly handle: BattleHandle,
  ) {}

  /** Creates a fresh battle; call `start()` once to play the send-outs. */
  static async create(config: BattleConfig, difficulty: Difficulty, requireTrainerAI = false): Promise<EngineBattle> {
    const engine = await getEngine();
    return new EngineBattle(engine, await engine.createBattle(config, { difficulty, requireTrainerAI }));
  }

  /** Rebuilds a saved battle (already started). Rejects with `replay-diverged` when the log cannot be replayed. */
  static async restore(saved: SerializedBattle, difficulty: Difficulty, requireTrainerAI = false): Promise<EngineBattle> {
    const engine = await getEngine();
    return new EngineBattle(engine, await engine.restoreBattle(saved, { difficulty, requireTrainerAI }));
  }

  /** The effective config (seed included). */
  get config(): BattleConfig {
    return this.handle.config;
  }

  /** State when the battle was created or restored. */
  get initialSnapshot(): BattleSnapshot {
    return this.handle.snapshot;
  }

  /** Save of the battle when it was created or restored. */
  get initialSave(): SerializedBattle {
    return this.handle.save;
  }

  /** Plays the intro switch-ins (fresh battle) or returns the current state (restored battle). */
  start(): Promise<TurnUpdate> {
    return this.engine.startBattle(this.handle.id);
  }

  submit(choice: string): Promise<SubmitUpdate> {
    return this.engine.submitChoice(this.handle.id, choice);
  }

  forfeit(): Promise<TurnUpdate> {
    return this.engine.forfeitBattle(this.handle.id);
  }

  serialize(): Promise<SerializedBattle> {
    return this.engine.serializeBattle(this.handle.id);
  }

  /** Frees the battle in the engine. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.engine.disposeBattle(this.handle.id).catch(() => undefined);
  }
}
