/**
 * Engine RPC and engine API: the transport (ordering, errors, cloning, disconnects) and parity of a battle
 * driven through the engine — over a real MessageChannel, i.e. with structured cloning like the worker —
 * with the same battle driven directly through the synchronous core.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBattleSession } from '@/lib/battle';
import type { BattleConfig, PlayerRequest, SerializedBattle } from '@/lib/battle/types';
import { createOpponentAI } from '@/lib/ai';
import { getTrainer } from '@/data/trainers';
import { trainerToSets } from '@/lib/game/trainerTeam';
import { DEFAULT_TEAM_SETTINGS, generateTeam, toSets } from '@/lib/teams';
import { seedFromString } from '@/lib/util/seed';
import { createEngineApi } from './api';
import { connect, local, serve, RpcDisconnectedError, type RpcEndpoint } from './rpc';
import { ENGINE_METHODS, type EngineApi } from './types';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

/** Serves `handlers` on one end of a MessageChannel and connects to it from the other end. */
function channel<T extends object>(handlers: T, methods: Parameters<typeof connect<T>>[1]) {
  const { port1, port2 } = new MessageChannel();
  const stop = serve(port1 as unknown as RpcEndpoint, handlers);
  const conn = connect<T>(port2 as unknown as RpcEndpoint, methods);
  cleanups.push(() => {
    stop();
    conn.close();
    port1.close();
    port2.close();
  });
  return conn;
}

describe('rpc', () => {
  const handlers = {
    log: [] as string[],
    add(a: number, b: number) {
      return a + b;
    },
    async slowPush(value: string) {
      await new Promise((r) => setTimeout(r, 20));
      this.log.push(value);
      return [...this.log];
    },
    push(value: string) {
      this.log.push(value);
      return [...this.log];
    },
    fail(message: string): never {
      const err = new Error(message);
      err.name = 'CustomError';
      throw err;
    },
    uncloneable() {
      return { fn: () => 1 };
    },
    mutate(obj: { n: number }) {
      obj.n += 1;
      return obj;
    },
  };
  const methods = ['add', 'slowPush', 'push', 'fail', 'uncloneable', 'mutate'] as const;

  it('calls handlers and resolves with their results', async () => {
    const { remote } = channel(handlers, methods);
    await expect(remote.add(2, 3)).resolves.toBe(5);
  });

  it('answers calls one at a time in arrival order', async () => {
    handlers.log = [];
    const { remote } = channel(handlers, methods);
    const [slow, fast] = await Promise.all([remote.slowPush('first'), remote.push('second')]);
    expect(slow).toEqual(['first']);
    expect(fast).toEqual(['first', 'second']);
  });

  it('rejects with the handler error (name and message preserved)', async () => {
    const { remote } = channel(handlers, methods);
    await expect(remote.fail('boom')).rejects.toMatchObject({ name: 'CustomError', message: 'boom' });
    // The connection keeps working after an error.
    await expect(remote.add(1, 1)).resolves.toBe(2);
  });

  it('rejects instead of hanging when a result cannot be cloned', async () => {
    const { remote } = channel(handlers, methods);
    await expect(remote.uncloneable()).rejects.toThrow();
    await expect(remote.add(1, 2)).resolves.toBe(3);
  });

  it('rejects unknown methods without touching inherited properties', async () => {
    const { remote } = channel(handlers as object, ['toString', 'add'] as never);
    await expect((remote as unknown as { toString: () => Promise<string> }).toString()).rejects.toThrow(/Unknown RPC method/);
  });

  it('fails pending and later calls once the connection is failed', async () => {
    const conn = channel(handlers, methods);
    const waiting = conn.remote.slowPush('x');
    conn.fail(new RpcDisconnectedError('gone'));
    await expect(waiting).rejects.toBeInstanceOf(RpcDisconnectedError);
    await expect(conn.remote.add(1, 1)).rejects.toThrow('gone');
    expect(conn.pending).toBe(0);
  });

  it('local() mirrors the worker: async, ordered and cloned', async () => {
    handlers.log = [];
    const remote = local(handlers, methods);
    const input = { n: 1 };
    const out = await remote.mutate(input);
    expect(out).toEqual({ n: 2 });
    expect(input).toEqual({ n: 1 });
    const [a, b] = await Promise.all([remote.slowPush('a'), remote.push('b')]);
    expect(a).toEqual(['a']);
    expect(b).toEqual(['a', 'b']);
    await expect(remote.uncloneable()).rejects.toThrow();
  });

  it('lists every engine method', () => {
    const api = createEngineApi();
    const own = Object.keys(api).sort();
    expect([...ENGINE_METHODS].sort()).toEqual(own);
  });
});

/* ---- engine API ---------------------------------------------------------------------------------- */

async function cynthiaConfig(seedName: string): Promise<BattleConfig> {
  const trainer = getTrainer('cynthia')!;
  const team = await generateTeam({ ...DEFAULT_TEAM_SETTINGS, level: 100 }, `engine-${seedName}`);
  return {
    seed: seedFromString(seedName),
    player: { name: 'Challenger', team: toSets(team) },
    opponent: { name: trainer.name, team: trainerToSets(trainer, 100), difficulty: 'champion', trainerId: trainer.id },
  };
}

/** Deterministic player policy: first usable move, else the first healthy switch. */
function choose(req: PlayerRequest | null): string | null {
  if (!req || req.kind === 'wait') return null;
  const switchIdx = req.team.findIndex((p) => !p.active && !p.fainted);
  if (req.kind === 'switch') return switchIdx >= 0 ? `switch ${switchIdx + 1}` : 'pass';
  const move = req.active.moves.findIndex((m) => !m.disabled && m.pp > 0);
  return move >= 0 ? `move ${move + 1}` : 'move 1';
}

describe('engine over a MessageChannel', () => {
  it('does not silently replace the trainer AI when a Daily needs a verifiable replay', async () => {
    const config = await cynthiaConfig('ai-unavailable');
    const engine = createEngineApi();
    const agent = { difficulty: config.opponent.difficulty, requireTrainerAI: true };
    const { save } = await engine.createBattle(config, agent);
    vi.doMock('@/lib/ai', () => ({ createOpponentAI: () => { throw new Error('AI unavailable'); } }));
    try {
      await expect(engine.createBattle(config, agent)).rejects.toThrow('AI unavailable');
      await expect(engine.restoreBattle(save, agent)).rejects.toThrow('AI unavailable');
    } finally {
      vi.doUnmock('@/lib/ai');
    }
  });

  it('plays exactly like the synchronous core and saves after every advance', async () => {
    const config = await cynthiaConfig('parity');
    const direct = await createBattleSession(config, { ai: createOpponentAI('champion') });
    const { remote } = channel<EngineApi>(createEngineApi(), ENGINE_METHODS);
    const handle = await remote.createBattle(config, { difficulty: 'champion' });
    expect(handle.config.seed).toBe(config.seed);
    expect(handle.snapshot).toEqual(direct.snapshot());
    expect(handle.save).toEqual(direct.serialize());

    const startRemote = await remote.startBattle(handle.id);
    expect(startRemote.result).toEqual(direct.start());
    expect(startRemote.save).toEqual(direct.serialize());

    let request = startRemote.result.request;
    let turns = 0;
    while (!direct.ended && turns < 40) {
      const choice = choose(request);
      if (!choice) break;
      const fromEngine = await remote.submitChoice(handle.id, choice);
      const fromCore = direct.submit(choice);
      expect(fromEngine.result).toEqual(fromCore);
      expect(fromEngine.save).toEqual(fromCore.ok ? direct.serialize() : null);
      if (!fromCore.ok) break;
      request = fromCore.request;
      turns++;
    }
    expect(turns).toBeGreaterThan(3);
    await expect(remote.serializeBattle(handle.id)).resolves.toEqual(direct.serialize());
  });

  it('restores a saved battle to the same state and keeps playing in sync', async () => {
    const config = await cynthiaConfig('restore');
    const { remote } = channel<EngineApi>(createEngineApi(), ENGINE_METHODS);
    const original = await remote.createBattle(config, { difficulty: 'hard' });
    let request = (await remote.startBattle(original.id)).result.request;
    let save: SerializedBattle = original.save;
    for (let i = 0; i < 4; i++) {
      const update = await remote.submitChoice(original.id, choose(request)!);
      expect(update.result.ok).toBe(true);
      if (!update.result.ok) return;
      save = update.save!;
      request = update.result.request;
    }
    const restored = await remote.restoreBattle(save, { difficulty: 'hard' });
    const resumed = await remote.startBattle(restored.id);
    expect(resumed.result.events).toEqual([]);
    expect(resumed.result.snapshot).toEqual(restored.snapshot);
    expect(resumed.save).toEqual(save);

    const next = choose(resumed.result.request)!;
    const a = await remote.submitChoice(original.id, next);
    const b = await remote.submitChoice(restored.id, next);
    expect(b.result).toEqual(a.result);
    expect(b.save).toEqual(a.save);
  });

  it('rejects a save that cannot be replayed with replay-diverged', async () => {
    const config = await cynthiaConfig('diverge');
    const { remote } = channel<EngineApi>(createEngineApi(), ENGINE_METHODS);
    const handle = await remote.createBattle(config, { difficulty: 'normal' });
    await remote.startBattle(handle.id);
    const save = await remote.serializeBattle(handle.id);
    const broken: SerializedBattle = { ...save, inputLog: [...save.inputLog, '>p1 move 9'] };
    await expect(remote.restoreBattle(broken, { difficulty: 'normal' })).rejects.toThrow('replay-diverged');
  });

  it('refused choices change nothing and return no save', async () => {
    const config = await cynthiaConfig('refused');
    const { remote } = channel<EngineApi>(createEngineApi(), ENGINE_METHODS);
    const handle = await remote.createBattle(config, { difficulty: 'normal' });
    await remote.startBattle(handle.id);
    const before = await remote.serializeBattle(handle.id);
    const update = await remote.submitChoice(handle.id, 'move 9');
    expect(update.result.ok).toBe(false);
    expect(update.save).toBeNull();
    await expect(remote.serializeBattle(handle.id)).resolves.toEqual(before);
  });

  it('forfeits, disposes and forgets battles', async () => {
    const config = await cynthiaConfig('forfeit');
    const { remote } = channel<EngineApi>(createEngineApi(), ENGINE_METHODS);
    const handle = await remote.createBattle(config, { difficulty: 'normal' });
    await remote.startBattle(handle.id);
    const forfeit = await remote.forfeitBattle(handle.id);
    expect(forfeit.result.ended).toBe(true);
    expect(forfeit.result.winner).toBe('p2');
    expect(forfeit.save.inputLog.some((l) => l.startsWith('>forcewin p2'))).toBe(true);
    await expect(remote.disposeBattle(handle.id)).resolves.toBe(true);
    await expect(remote.disposeBattle(handle.id)).resolves.toBe(false);
    await expect(remote.startBattle(handle.id)).rejects.toThrow(/Unknown battle/);
  });

  it('generates the same team as the direct generator', async () => {
    const { remote } = channel<EngineApi>(createEngineApi(), ENGINE_METHODS);
    const settings = { ...DEFAULT_TEAM_SETTINGS, level: 50 as const };
    const viaEngine = await remote.generateTeam(settings, 'engine-team');
    const direct = await generateTeam(settings, 'engine-team');
    expect(viaEngine).toEqual(direct);
  });
});
