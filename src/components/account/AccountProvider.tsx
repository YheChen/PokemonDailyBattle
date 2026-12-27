'use client';
/**
 * Optional accounts in the browser. Signed out (or with accounts off), nothing changes: every mode reads and writes
 * this browser's localStorage. Signed in, the provider mirrors the account's server stats and official Dailies
 * into an account scope of localStorage (so the existing stats views keep working), sends Free Battle / Boss Rush
 * / Custom results to the account, and runs the official Daily start and verification calls.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { accountApi, signOutOfAccount, type DailyRunBody } from '@/lib/account/client';
import type { AccountState, DailyStanding, OfficialDaily } from '@/lib/account/types';
import type { BattleResult } from '@/lib/battle/types';
import { addDaysKey } from '@/lib/account/dates';
import { inputLogForfeited, playerChoicesFromInputLog } from '@/lib/game/dailyBattle';
import {
  STORAGE_KEYS,
  accountDailyKey,
  accountStatsKey,
  applyBattleResult,
  clearPendingDaily,
  getAccountOutbox,
  getPendingDaily,
  getStorageScope,
  removeFromAccountOutbox,
  removeKey,
  savePendingDaily,
  setAccountOutboxListener,
  setStorageScope,
  writeJSON,
  type DailyRecord,
  type PendingDailyRun,
  type PlayerStats,
} from '@/lib/storage';
import { OnboardingDialog } from './OnboardingDialog';

export interface ProviderInfo {
  id: string;
  label: string;
}

export type AccountStatus = 'disabled' | 'loading' | 'signed-out' | 'signed-in' | 'unreachable';

export type StartOfficialOutcome = { ok: true; attempt: OfficialDaily } | { ok: false; error: string };

export type SubmitOfficialOutcome =
  | { kind: 'verified'; attempt: OfficialDaily; standing: DailyStanding | null }
  | { kind: 'rejected' | 'closed'; attempt: OfficialDaily | null; message: string }
  | { kind: 'pending'; message: string };

export interface AccountContextValue {
  /** Accounts are configured on this deployment. */
  enabled: boolean;
  providers: ProviderInfo[];
  devLogin: boolean;
  status: AccountStatus;
  userId: string | null;
  state: AccountState | null;
  refresh(): Promise<void>;
  startDaily(date: string, lead: number): Promise<StartOfficialOutcome>;
  /** Sends a finished official Daily for verification (kept and retried if the network fails). */
  submitDaily(run: { date: string; lead: number; inputLog: string[]; result: BattleResult }): Promise<SubmitOfficialOutcome>;
  rename(displayName: string): Promise<string | null>;
  signOut(): Promise<string | null>;
}

const DISABLED: AccountContextValue = {
  enabled: false,
  providers: [],
  devLogin: false,
  status: 'disabled',
  userId: null,
  state: null,
  refresh: async () => {},
  startDaily: async () => ({ ok: false, error: 'Accounts are not available.' }),
  submitDaily: async () => ({ kind: 'pending', message: 'Accounts are not available.' }),
  rename: async () => 'Accounts are not available.',
  signOut: async () => null,
};

const AccountContext = createContext<AccountContextValue>(DISABLED);

export function useAccount(): AccountContextValue {
  return useContext(AccountContext);
}

/** The Daily record the stats and Daily views read, from a server attempt. */
export function officialRecord(d: OfficialDaily, standing: DailyStanding | null): DailyRecord {
  return {
    date: d.date,
    trainerId: d.trainerId,
    status: d.status === 'in_progress' ? 'in-progress' : d.status === 'won' ? 'won' : 'lost',
    result: d.result ?? undefined,
    startedAt: d.startedAt,
    official: {
      status: d.status,
      lead: d.lead,
      rejectReason: d.rejectReason,
      rank: standing?.rank || undefined,
      players: standing?.players || undefined,
    },
  };
}

/** Server stats plus the results still waiting in the outbox (so a battle shows up before it is sent). */
function withOutbox(stats: PlayerStats, userId: string): PlayerStats {
  return getAccountOutbox(userId).reduce<PlayerStats>(
    (s, e) => (e.type === 'battle' ? applyBattleResult(s, e.result) : { ...s, bestBossRush: Math.max(s.bestBossRush, e.defeated) }),
    stats,
  );
}

function runBody(run: PendingDailyRun): DailyRunBody {
  return { date: run.date, lead: run.lead, choices: run.choices, forfeited: run.forfeited, claim: run.claim };
}

export function AccountProvider({
  enabled,
  providers,
  devLogin,
  children,
}: {
  enabled: boolean;
  providers: ProviderInfo[];
  devLogin: boolean;
  children: ReactNode;
}) {
  const [status, setStatus] = useState<AccountStatus>(enabled ? 'loading' : 'disabled');
  const [userId, setUserId] = useState<string | null>(null);
  const [state, setState] = useState<AccountState | null>(null);
  const flushing = useRef(new Set<string>());
  const submitting = useRef(new Set<string>());
  // Discard account reads that predate sign-out, a newer read or a successful write.
  const revision = useRef(0);

  const writeStats = useCallback((uid: string, stats: PlayerStats) => {
    writeJSON(accountStatsKey(uid), withOutbox(stats, uid));
  }, []);

  /** Writes the server state into the account mirror. */
  const applyState = useCallback(
    (uid: string, next: AccountState) => {
      if (uid !== getStorageScope()) return;
      revision.current++;
      writeStats(uid, next.stats);
      const seen = new Set<string>();
      for (const d of next.dailies) {
        seen.add(d.date);
        if (d.status === 'in_progress' && getPendingDaily(uid, d.date)) continue;
        writeJSON(accountDailyKey(uid, d.date), officialRecord(d, d.date === next.today ? next.standing : null));
      }
      for (const date of [next.today, addDaysKey(next.today, -1), addDaysKey(next.today, -2)]) {
        if (!seen.has(date) && !getPendingDaily(uid, date)) removeKey(accountDailyKey(uid, date));
      }
      setState(next);
    },
    [writeStats],
  );

  const flushOutbox = useCallback(
    async (uid: string) => {
      if (flushing.current.has(uid)) return;
      flushing.current.add(uid);
      try {
        for (let round = 0; round < 10 && uid === getStorageScope(); round++) {
          const batch = getAccountOutbox(uid).slice(0, 50);
          if (!batch.length) break;
          const res = await accountApi.events(batch, uid);
          if (res.ok) {
            removeFromAccountOutbox(uid, batch.map((e) => e.id));
            if (uid !== getStorageScope()) break;
            revision.current++;
            writeStats(uid, res.data.stats);
            setState((s) => (s ? { ...s, stats: res.data.stats } : s));
          } else if (res.status === 400) {
            // Never acceptable (malformed or a mode the server refuses): drop rather than retry forever.
            removeFromAccountOutbox(uid, batch.map((e) => e.id));
          } else {
            break; // offline or signed out: keep the queue for later
          }
        }
      } finally {
        flushing.current.delete(uid);
      }
    },
    [writeStats],
  );

  const sendPending = useCallback(
    async (uid: string, run: PendingDailyRun): Promise<SubmitOfficialOutcome> => {
      const key = accountDailyKey(uid, run.date);
      if (submitting.current.has(key)) return { kind: 'pending', message: 'Verification already in progress.' };
      submitting.current.add(key);
      const res = await accountApi.submitDaily(runBody(run), uid).finally(() => submitting.current.delete(key));
      if (uid !== getStorageScope() || (!res.ok && res.error.code === 'account-changed')) {
        return { kind: 'pending', message: 'Sign back into the original account to verify this result.' };
      }
      if (res.ok) {
        clearPendingDaily(uid, run.date);
        revision.current++;
        const { attempt, stats, standing } = res.data;
        writeStats(uid, stats);
        writeJSON(accountDailyKey(uid, attempt.date), officialRecord(attempt, standing));
        setState((s) => s && ({
          ...s,
          stats,
          standing: s.today === attempt.date ? standing : s.standing,
          dailies: [attempt, ...s.dailies.filter((d) => d.date !== attempt.date)],
        }));
        return { kind: 'verified', attempt, standing };
      }
      if (res.status === 0 || res.status >= 500 || res.status === 401) {
        return { kind: 'pending', message: 'Your result is saved in this browser and will be verified when the server can be reached.' };
      }
      clearPendingDaily(uid, run.date);
      revision.current++;
      const attempt = res.error.attempt ?? null;
      if (attempt) writeJSON(accountDailyKey(uid, attempt.date), officialRecord(attempt, null));
      else removeKey(accountDailyKey(uid, run.date));
      return { kind: res.error.code === 'closed' ? 'closed' : 'rejected', attempt, message: res.error.error };
    },
    [writeStats],
  );

  /** Applies a GET /api/account answer: scope, mirror, queued results and a pending Daily verification. */
  const applyResponse = useCallback(
    async (res: Awaited<ReturnType<typeof accountApi.get>>) => {
      if (!res.ok) {
        const remembered = getStorageScope();
        setUserId(remembered);
        setStatus(remembered || res.status >= 500 ? 'unreachable' : 'signed-out');
        return;
      }
      const { user, state: next } = res.data;
      if (!res.data.enabled || !user || !next) {
        setStorageScope(null);
        setUserId(null);
        setState(null);
        setStatus(res.data.enabled ? 'signed-out' : 'disabled');
        return;
      }
      setStorageScope(user.id);
      setUserId(user.id);
      applyState(user.id, next);
      setStatus('signed-in');
      await flushOutbox(user.id);
      // A response may predate a newly started game. Only a known closed
      // attempt invalidates its pending result, never a missing row.
      for (const attempt of next.dailies) {
        if (user.id !== getStorageScope()) return;
        const pending = getPendingDaily(user.id, attempt.date);
        if (!pending) continue;
        if (attempt.status === 'in_progress') await sendPending(user.id, pending);
        else clearPendingDaily(user.id, pending.date);
      }
    },
    [applyState, flushOutbox, sendPending],
  );

  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!enabled) return;
    const request = ++revision.current;
    const response = await accountApi.get();
    if (!signal?.aborted && request === revision.current) await applyResponse(response);
  }, [enabled, applyResponse]);

  useEffect(() => {
    if (!enabled) {
      setStorageScope(null);
      return;
    }
    const controller = new AbortController();
    const load = () => void refresh(controller.signal);
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEYS.account || event.key === null) load();
    };
    load();
    window.addEventListener('online', load);
    window.addEventListener('storage', onStorage);
    return () => {
      controller.abort();
      window.removeEventListener('online', load);
      window.removeEventListener('storage', onStorage);
    };
  }, [enabled, refresh]);

  useEffect(() => {
    if (!userId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setAccountOutboxListener((uid) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void flushOutbox(uid), 400);
    });
    return () => {
      if (timer) clearTimeout(timer);
      setAccountOutboxListener(null);
    };
  }, [userId, flushOutbox]);

  const startDaily = useCallback(
    async (date: string, lead: number): Promise<StartOfficialOutcome> => {
      if (!userId) return { ok: false, error: 'Sign in to play the official Daily.' };
      const res = await accountApi.startDaily(date, lead, userId);
      if (userId !== getStorageScope()) return { ok: false, error: 'The signed-in account changed.' };
      if (!res.ok) return { ok: false, error: res.error.error };
      revision.current++;
      const { attempt } = res.data;
      writeJSON(accountDailyKey(userId, date), officialRecord(attempt, null));
      setState((s) => (s ? { ...s, dailies: [attempt, ...s.dailies.filter((d) => d.date !== date)] } : s));
      return { ok: true, attempt };
    },
    [userId],
  );

  const submitDaily = useCallback<AccountContextValue['submitDaily']>(
    async ({ date, lead, inputLog, result }) => {
      if (!userId) return { kind: 'pending', message: 'Signed out: the result could not be sent.' };
      const forfeited = result.forfeited || inputLogForfeited(inputLog);
      const run: PendingDailyRun = {
        date,
        lead,
        choices: playerChoicesFromInputLog(inputLog),
        forfeited,
        // A forfeit's turn count may come from a save rather than the engine: claim only the loss.
        claim: forfeited ? { won: false } : { won: result.won, turns: result.turns, pokemonLeft: result.playerRemaining },
        result,
      };
      savePendingDaily(userId, run);
      const existing = state?.dailies.find((d) => d.date === date);
      writeJSON(accountDailyKey(userId, date), {
        date,
        trainerId: existing?.trainerId ?? result.trainerId ?? '',
        status: result.won ? 'won' : 'lost',
        result,
        startedAt: existing?.startedAt ?? result.finishedAt,
        official: { status: 'pending', lead },
      } satisfies DailyRecord);
      return sendPending(userId, run);
    },
    [userId, state, sendPending],
  );

  const rename = useCallback(
    async (displayName: string) => {
      if (!userId) return 'Sign in first.';
      const res = await accountApi.rename(displayName, userId);
      if (!res.ok) return res.error.error;
      applyState(userId, res.data.state);
      return null;
    },
    [userId, applyState],
  );

  const signOut = useCallback(async () => {
    const error = await signOutOfAccount();
    if (error) return error;
    revision.current++;
    setStorageScope(null);
    setUserId(null);
    setState(null);
    setStatus('signed-out');
    return null;
  }, []);

  const value = useMemo<AccountContextValue>(
    () => ({ enabled, providers, devLogin, status, userId, state, refresh, startDaily, submitDaily, rename, signOut }),
    [enabled, providers, devLogin, status, userId, state, refresh, startDaily, submitDaily, rename, signOut],
  );

  return (
    <AccountContext.Provider value={value}>
      {children}
      {userId && state && !state.profile.onboarded ? (
        <OnboardingDialog
          key={userId}
          userId={userId}
          suggestedName={state.profile.displayName}
          onDone={(next) => applyState(userId, next)}
        />
      ) : null}
    </AccountContext.Provider>
  );
}
