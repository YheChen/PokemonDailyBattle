/**
 * The engine API implementation: owns battle sessions (src/lib/battle), their opponent agents (src/lib/ai)
 * and team generation (src/lib/teams). It runs inside the engine worker (engine.worker.ts) or, when workers
 * are unavailable, on the main thread through `local()` (client.ts). Heavy libraries stay behind dynamic
 * imports so each call only loads what it needs.
 */
import type { BattleSession, OpponentAgent } from '@/lib/battle/types';
import type { AgentSpec, BattleHandle, EngineApi } from './types';

/** Sessions kept alive at once; the oldest is dropped beyond this (pages dispose theirs on unmount). */
export const MAX_ENGINE_BATTLES = 8;

async function loadAgent({ difficulty, requireTrainerAI }: AgentSpec): Promise<OpponentAgent | undefined> {
  try {
    const { createOpponentAI } = await import('@/lib/ai');
    return createOpponentAI(difficulty);
  } catch (err) {
    if (requireTrainerAI) throw err;
    console.warn('[engine] opponent AI unavailable, using the built-in agent', err);
    return undefined;
  }
}

export function createEngineApi(): EngineApi {
  const sessions = new Map<number, BattleSession>();
  let nextId = 1;

  const register = (session: BattleSession): BattleHandle => {
    const id = nextId++;
    sessions.set(id, session);
    while (sessions.size > MAX_ENGINE_BATTLES) {
      const oldest = sessions.keys().next().value;
      if (oldest === undefined) break;
      sessions.delete(oldest);
    }
    return { id, config: session.config, snapshot: session.snapshot(), save: session.serialize() };
  };

  const get = (id: number): BattleSession => {
    const session = sessions.get(id);
    if (!session) throw new Error(`Unknown battle #${id}: it was disposed or the engine restarted.`);
    return session;
  };

  const agentOptions = async (agent: AgentSpec) => {
    const ai = await loadAgent(agent);
    return ai ? { ai } : {};
  };

  return {
    ping: () => 'pong',

    async createBattle(config, agent) {
      const [{ createBattleSession }, opts] = await Promise.all([import('@/lib/battle'), agentOptions(agent)]);
      return register(await createBattleSession(config, opts));
    },

    async restoreBattle(saved, agent) {
      const [{ restoreBattleSession }, opts] = await Promise.all([import('@/lib/battle'), agentOptions(agent)]);
      return register(await restoreBattleSession(saved, opts));
    },

    startBattle(id) {
      const session = get(id);
      const result = session.start();
      return { result, save: session.serialize() };
    },

    submitChoice(id, choice) {
      const session = get(id);
      const result = session.submit(choice);
      return { result, save: result.ok ? session.serialize() : null };
    },

    forfeitBattle(id) {
      const session = get(id);
      const result = session.forfeit();
      return { result, save: session.serialize() };
    },

    serializeBattle: (id) => get(id).serialize(),

    disposeBattle: (id) => sessions.delete(id),

    async generateTeam(settings, seed) {
      const { generateTeam } = await import('@/lib/teams');
      return generateTeam(settings, seed);
    },
  };
}
