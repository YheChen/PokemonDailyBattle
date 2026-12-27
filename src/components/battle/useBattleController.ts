'use client';
/**
 * Owns the battle for <BattleScreen />: boot (resume a saved battle or create a fresh one),
 * the intro → playing → ended phases, submitting choices, forfeiting, refresh-save and the result.
 *
 * The simulator and the opponent AI run in the engine worker (src/lib/engine), so every engine call is
 * asynchronous. One call is in flight at a time (`pending`); each result is saved before it is shown.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BattleResult, BattleSetup, BattleSnapshot, PlayerRequest, SerializedBattle, SubmitResult } from '@/lib/battle/types';
import { EngineBattle } from '@/lib/engine/battle';
import { getEngineMode, type EngineMode } from '@/lib/engine/client';
import { RpcDisconnectedError } from '@/lib/engine/rpc';
import { clearSavedBattle, getSavedBattle, matchesSavedBattle, saveBattle } from '@/lib/storage';
import { useSettings } from '@/lib/storage/useStorage';
import { useAnimationQueue, type AnimationQueue } from './animationQueue';
import { buildBattleResult, displayFromSnapshot, withoutActives, type DisplayState } from './displayState';

export type BattlePhase = 'loading' | 'intro' | 'playing' | 'ended';

/** How the finished battle was left: `exit` is true for the overlay's Exit / "Exit battle" (the result is recorded either way). */
export interface BattleFinishMeta {
  exit: boolean;
  /** The engine's input log of the finished battle (the player's own choices are what an official Daily submits). */
  inputLog: string[];
}

export type BattleFinishHandler = (result: BattleResult, meta: BattleFinishMeta) => void;

export interface BattleController {
  phase: BattlePhase;
  /** Fatal error while creating the battle (nothing can be played). */
  fatal: string | null;
  /** True when the battle was restored from a save (the intro is skipped). */
  resumed: boolean;
  snapshot: BattleSnapshot | null;
  request: PlayerRequest | null;
  queue: AnimationQueue;
  /** True when no animation is playing and the player may act on `request`. */
  menuReady: boolean;
  /** True while the engine works on a submitted choice (the opponent is "thinking"). */
  pending: boolean;
  /** Where the engine runs (`null` until it booted). */
  engine: EngineMode | null;
  /** Error returned by the engine for the last submitted choice (shown in the dialogue). */
  choiceError: string | null;
  result: BattleResult | null;
  forfeited: boolean;
  speed: ReturnType<typeof useSettings>['battleSpeed'];
  reducedMotion: boolean;
  /** Ends the intro and plays the send-outs. */
  beginBattle: () => void;
  submit: (choice: string) => void;
  forfeit: () => void;
  /** Clears the saved battle and hands the result to the mode exactly once (Continue and Exit both go through here). */
  finish: (opts?: { exit?: boolean }) => void;
  clearChoiceError: () => void;
}

const EMPTY_DISPLAY: DisplayState = {
  turn: 0,
  sides: {
    p1: { id: 'p1', name: '', active: null, party: [], sideConditions: {} },
    p2: { id: 'p2', name: '', active: null, party: [], sideConditions: {} },
  },
  field: { weather: '', terrain: '', pseudoWeather: [] },
  ended: false,
  winner: null,
};

interface Booted {
  battle: EngineBattle;
  resumed: boolean;
  forfeited: boolean;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Resumes the save under `setup.saveKey` only when it is the very same battle (same key, seed and
 * opponent — see `matchesSavedBattle`); a save left by another battle under the same key is cleared
 * and a fresh battle is created, so "Start Battle" never silently continues an old fight.
 */
async function boot(setup: BattleSetup): Promise<Booted> {
  const difficulty = setup.config.opponent.difficulty;
  if (setup.saveKey) {
    const saved = getSavedBattle(setup.saveKey);
    if (saved) {
      if (matchesSavedBattle(saved, setup)) {
        try {
          const battle = await EngineBattle.restore(saved.serialized, difficulty, setup.mode === 'daily');
          const forfeited = saved.serialized.inputLog.some((l) => l.startsWith('>forcewin p2'));
          return { battle, resumed: true, forfeited };
        } catch (err) {
          // An engine that is down says nothing about the save: keep it for the next attempt.
          if (err instanceof RpcDisconnectedError) throw err;
          console.warn('[battle] could not resume the saved battle, starting fresh', err);
          // Keep the old save until persist() has a replacement. A chunk load failure
          // can prevent both restoration and creation while the player is offline.
        }
      } else {
        console.info('[battle] the saved battle belongs to a different setup; starting fresh');
        clearSavedBattle(setup.saveKey);
      }
    }
  }
  const battle = await EngineBattle.create(setup.config, difficulty, setup.mode === 'daily');
  return { battle, resumed: false, forfeited: false };
}

export function useBattleController(setup: BattleSetup, onFinish: BattleFinishHandler): BattleController {
  const settings = useSettings();
  const speed = settings.battleSpeed;
  const reducedMotion = settings.reducedMotion;

  const [phase, setPhase] = useState<BattlePhase>('loading');
  const [fatal, setFatal] = useState<string | null>(null);
  const [resumed, setResumed] = useState(false);
  const [snapshot, setSnapshot] = useState<BattleSnapshot | null>(null);
  const [request, setRequest] = useState<PlayerRequest | null>(null);
  const [menuReady, setMenuReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [engine, setEngine] = useState<EngineMode | null>(null);
  const [choiceError, setChoiceError] = useState<string | null>(null);
  const [result, setResult] = useState<BattleResult | null>(null);
  const [forfeited, setForfeited] = useState(false);

  const battleRef = useRef<EngineBattle | null>(null);
  // Keep the last engine log in memory even if localStorage is unavailable. A restored
  // battle can already be over, so seed it before the first submit or forfeit.
  const inputLogRef = useRef<string[]>([]);
  const snapshotRef = useRef<BattleSnapshot | null>(null);
  const forfeitedRef = useRef(false);
  const finishedRef = useRef(false);
  /** An engine call (start / submit / forfeit) is in flight: synchronous guard against double clicks. */
  const busyRef = useRef(false);
  const bootRef = useRef<Promise<Booted> | null>(null);
  const mountedRef = useRef(false);
  const setupRef = useRef(setup);
  const onFinishRef = useRef(onFinish);
  useEffect(() => {
    setupRef.current = setup;
    onFinishRef.current = onFinish;
  });

  const endBattle = useCallback(() => {
    const snap = snapshotRef.current;
    if (!snap) return;
    setResult(buildBattleResult(snap, setupRef.current, { forfeited: forfeitedRef.current }));
    setPhase('ended');
  }, []);

  const onDrain = useCallback(() => {
    setMenuReady(true);
    if (snapshotRef.current?.ended) endBattle();
  }, [endBattle]);

  const queue = useAnimationQueue(EMPTY_DISPLAY, { speed, reducedMotion, onDrain });
  const { snap, say, enqueue } = queue;

  /**
   * Writes the refresh-resume save (the setup is stored with the battle's effective config, seed included).
   * A result that arrives after the screen unmounted (the player left mid-turn) still updates the save,
   * but only while that save is this battle's: it never overwrites another battle's save.
   */
  const persist = useCallback((battle: EngineBattle, save: SerializedBattle) => {
    inputLogRef.current = save.inputLog;
    const current = setupRef.current;
    if (!current.saveKey) return;
    const ownSetup: BattleSetup = { ...current, config: battle.config };
    if (!mountedRef.current && !matchesSavedBattle(getSavedBattle(current.saveKey), ownSetup)) return;
    try {
      saveBattle({ setup: ownSetup, serialized: save, savedAt: new Date().toISOString() });
    } catch (err) {
      console.warn('[battle] could not save the battle', err);
    }
  }, []);

  // Boot once (the promise lives in a ref so React Strict Mode's double effect reuses it).
  useEffect(() => {
    mountedRef.current = true;
    if (!bootRef.current) bootRef.current = boot(setupRef.current);
    bootRef.current.then(
      async ({ battle, resumed: wasResumed, forfeited: wasForfeited }) => {
        if (battleRef.current) return;
        if (!mountedRef.current) {
          battle.dispose();
          return;
        }
        battleRef.current = battle;
        inputLogRef.current = battle.initialSave.inputLog;
        setEngine(getEngineMode());
        const snap0 = battle.initialSnapshot;
        snapshotRef.current = snap0;
        forfeitedRef.current = wasForfeited;
        setForfeited(wasForfeited);
        setSnapshot(snap0);
        setResumed(wasResumed);
        if (!wasResumed) {
          // Save immediately: a refresh during the intro resumes this battle (and its generated team).
          persist(battle, battle.initialSave);
          snap(withoutActives(displayFromSnapshot(snap0)));
          setPhase('intro');
          return;
        }
        let started;
        try {
          started = (await battle.start()).result;
        } catch (err) {
          console.error('[battle] could not read the resumed battle', err);
          if (mountedRef.current) setFatal(errorMessage(err));
          return;
        }
        if (!mountedRef.current) return;
        snapshotRef.current = started.snapshot;
        setSnapshot(started.snapshot);
        setRequest(started.request);
        snap(displayFromSnapshot(started.snapshot));
        say('Battle resumed.');
        setMenuReady(true);
        if (started.snapshot.ended) {
          setResult(buildBattleResult(started.snapshot, setupRef.current, { forfeited: wasForfeited }));
          setPhase('ended');
        } else {
          setPhase('playing');
        }
      },
      (err: unknown) => {
        if (!mountedRef.current) return;
        console.error('[battle] could not create the battle', err);
        setFatal(errorMessage(err));
      },
    );
    return () => {
      mountedRef.current = false;
      // Free the engine battle once the screen is really gone. Strict Mode re-runs this effect at once
      // and keeps the same battle, so wait a tick before deciding.
      setTimeout(() => {
        if (!mountedRef.current) battleRef.current?.dispose();
      }, 0);
    };
  }, [snap, say, persist]);

  const beginBattle = useCallback(() => {
    const battle = battleRef.current;
    if (!battle || phase !== 'intro' || busyRef.current) return;
    busyRef.current = true;
    setPhase('playing');
    setMenuReady(false);
    battle
      .start()
      .then(
        ({ result: started, save }) => {
          // Persist before the first choice so a refresh between the send-outs and the first move resumes.
          persist(battle, save);
          if (!mountedRef.current) return;
          snapshotRef.current = started.snapshot;
          setSnapshot(started.snapshot);
          setRequest(started.request);
          enqueue(started.events, started.snapshot);
        },
        (err: unknown) => {
          console.error('[battle] start failed', err);
          if (mountedRef.current) setFatal(errorMessage(err));
        },
      )
      .finally(() => {
        busyRef.current = false;
      });
  }, [enqueue, persist, phase]);

  const submit = useCallback(
    (choice: string) => {
      const battle = battleRef.current;
      if (!battle || phase !== 'playing' || !menuReady || busyRef.current) return;
      busyRef.current = true;
      setPending(true);
      setMenuReady(false);
      battle
        .submit(choice)
        .catch((err: unknown): { result: SubmitResult; save: null } => ({
          result: { ok: false, error: errorMessage(err), request: null },
          save: null,
        }))
        .then(({ result: res, save }) => {
          if (save) persist(battle, save);
          if (!mountedRef.current) return;
          setPending(false);
          if (!res.ok) {
            setChoiceError(res.error || 'That choice is not possible right now.');
            // The engine's current request may differ from the one the menu was built from (e.g. trapped):
            // adopt it so the re-opened menu reflects what is actually possible.
            if (res.request) setRequest(res.request);
            setMenuReady(true);
            return;
          }
          setChoiceError(null);
          snapshotRef.current = res.snapshot;
          setSnapshot(res.snapshot);
          setRequest(res.request);
          enqueue(res.events, res.snapshot);
        })
        .finally(() => {
          busyRef.current = false;
        });
    },
    [enqueue, menuReady, persist, phase],
  );

  const forfeit = useCallback(() => {
    const battle = battleRef.current;
    if (!battle || phase !== 'playing' || busyRef.current) return;
    busyRef.current = true;
    forfeitedRef.current = true;
    setForfeited(true);
    setChoiceError(null);
    setPending(true);
    setMenuReady(false);
    battle
      .forfeit()
      .then(
        ({ result: res, save }) => {
          persist(battle, save);
          if (!mountedRef.current) return;
          snapshotRef.current = res.snapshot;
          setSnapshot(res.snapshot);
          setRequest(null);
          enqueue(res.events, res.snapshot);
        },
        (err: unknown) => {
          console.error('[battle] forfeit failed', err);
          forfeitedRef.current = false;
          if (!mountedRef.current) return;
          setForfeited(false);
          setChoiceError(errorMessage(err));
          setMenuReady(true);
        },
      )
      .finally(() => {
        busyRef.current = false;
        if (mountedRef.current) setPending(false);
      });
  }, [enqueue, persist, phase]);

  const finish = useCallback(
    (opts?: { exit?: boolean }) => {
      if (!result || finishedRef.current) return;
      finishedRef.current = true;
      clearSavedBattle(setupRef.current.saveKey);
      onFinishRef.current(result, { exit: !!opts?.exit, inputLog: inputLogRef.current });
    },
    [result],
  );

  const clearChoiceError = useCallback(() => setChoiceError(null), []);

  return useMemo<BattleController>(
    () => ({
      phase, fatal, resumed, snapshot, request, queue, menuReady, pending, engine, choiceError, result, forfeited, speed, reducedMotion,
      beginBattle, submit, forfeit, finish, clearChoiceError,
    }),
    [phase, fatal, resumed, snapshot, request, queue, menuReady, pending, engine, choiceError, result, forfeited, speed, reducedMotion, beginBattle, submit, forfeit, finish, clearChoiceError],
  );
}
