'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { getTrainer } from '@/data/trainers';
import type { BattleFinishMeta } from '@/components/battle/useBattleController';
import type { BattleResult, BattleSetup } from '@/lib/battle/types';
import { oldestOpenDate, SUBMIT_GRACE_HOURS } from '@/lib/account/dates';
import { getDailyInfo, type DailyInfo } from '@/lib/game/daily';
import { buildDailySetup } from '@/lib/game/dailyBattle';
import { forfeitResult, forfeitResultFromSave } from '@/lib/game/results';
import { buildShareText } from '@/lib/game/share';
import {
  STORAGE_KEYS,
  clearDailyRecord,
  clearSavedBattle,
  effectiveDailyStreak,
  getDailyRecord,
  getSavedBattle,
  listSavedBattles,
  recordBattleResult,
  saveDailyRecord,
  winRate,
  type DailyRecord,
  type SavedBattle,
} from '@/lib/storage';
import { useHydrated, useSettings, useStats, useStorageRaw, useStorageScope } from '@/lib/storage/useStorage';
import { useAccount, type SubmitOfficialOutcome } from '@/components/account/AccountProvider';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Panel } from '@/components/ui/Panel';
import { Spinner } from '@/components/ui/Spinner';
import { TeamPreview, useGeneratedTeam } from '@/components/team';
import { BattleHost, Countdown, ModeHeader, OpponentCard, ResultCard, ResumeBanner, ShareResult, useSavedBattle } from '@/components/modes';

/**
 * Save key of the daily battle for a date (one per day so other modes never collide with it). A signed-in
 * player's official attempt has its own key, so a signed-out save can never be resumed as an official one.
 */
function dailySaveKey(date: string, userId: string | null = null): string {
  return userId ? `daily-${date}-${userId}` : `daily-${date}`;
}

const DAILY_SAVE_KEY_RE = /^daily-(\d{4}-\d{2}-\d{2})$/;
const OFFICIAL_SAVE_KEY_RE = /^daily-(\d{4}-\d{2}-\d{2})-(.+)$/;

/** Writes the daily record and the stats for an attempt that ended in a loss (played or forfeited). */
function finalizeDailyLoss(date: string, trainerId: string, result: BattleResult): void {
  const existing = getDailyRecord(date);
  if (existing && existing.status !== 'in-progress') return;
  recordBattleResult(result, { dailyDate: date });
  saveDailyRecord({ date, trainerId, status: 'lost', result, startedAt: existing?.startedAt ?? result.finishedAt });
}

type Notice = { tone: 'info' | 'error'; text: string } | null;

function noticeFor(outcome: SubmitOfficialOutcome): Notice {
  if (outcome.kind === 'verified') return null;
  return { tone: outcome.kind === 'pending' ? 'info' : 'error', text: outcome.message };
}

/**
 * Daily challenge: the same trainer, team and battle seed for everyone on a given UTC date.
 * One official attempt per day: once started, the battle can only be finished or forfeited.
 * Refreshing resumes the saved battle. Signed in, the attempt is registered on the server when it starts and
 * the finished battle is verified there (the player's choices are replayed against the trainer's AI).
 */
export function DailyChallenge() {
  // Switching accounts must unmount the previous player's battle and its finish handler together.
  const scope = useStorageScope();
  return <PlayerDaily key={scope ? `account:${scope}` : 'local'} userId={scope} />;
}

function PlayerDaily({ userId }: { userId: string | null }) {
  const hydrated = useHydrated();
  const settings = useSettings();
  const stats = useStats();
  const account = useAccount();
  const accountPending = account.status === 'loading' || account.userId !== userId;
  // A remembered account can resume an existing save while offline and queue its result for verification.
  const cannotStart = accountPending || account.status === 'unreachable';
  const official = !!userId;
  const { submitDaily, startDaily, refresh } = account;

  // The UTC date is only read on the client (after hydration) so server and client never disagree;
  // `rollover` bumps when the countdown reaches zero so the page moves on to the next day.
  const [rollover, setRollover] = useState(0);
  const { info, oldest } = useMemo<{ info: DailyInfo | null; oldest: string }>(() => {
    void rollover;
    if (!hydrated) return { info: null, oldest: '' };
    const now = new Date();
    return { info: getDailyInfo(now.toISOString().slice(0, 10)), oldest: oldestOpenDate(now) };
  }, [hydrated, rollover]);
  const trainer = info ? getTrainer(info.trainerId) ?? null : null;

  const recordRaw = useStorageRaw(info ? STORAGE_KEYS.daily(info.date) : STORAGE_KEYS.daily('none'));
  const record = useMemo<DailyRecord | null>(() => (info && recordRaw != null ? getDailyRecord(info.date) : null), [info, recordRaw]);

  const saveKey = info && !accountPending ? dailySaveKey(info.date, userId) : null;
  const saved = useSavedBattle(saveKey);
  const previousDate = info && official && !accountPending && oldest < info.date ? oldest : null;
  const previousSave = useSavedBattle(previousDate ? dailySaveKey(previousDate, userId) : null);
  const previousRaw = useStorageRaw(STORAGE_KEYS.daily(previousDate ?? 'none'));
  const previous = previousDate && previousRaw ? getDailyRecord(previousDate) : null;
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const report = useCallback((outcome: SubmitOfficialOutcome) => setNotice(noticeFor(outcome)), []);

  // Local attempts expire at midnight. The server owns expiry for official runs. A second tab
  // loading today's page must not forfeit a battle still open in another tab during the grace period.
  useEffect(() => {
    if (!info || accountPending) return;
    for (const s of listSavedBattles()) {
      const key = s.setup.saveKey ?? '';
      if (official) {
        const m = OFFICIAL_SAVE_KEY_RE.exec(key);
        if (m && m[2] === userId && m[1] < oldest) clearSavedBattle(key);
        continue;
      }
      const m = DAILY_SAVE_KEY_RE.exec(key);
      if (!m || m[1] >= info.date) continue;
      const date = m[1];
      const rec = getDailyRecord(date);
      finalizeDailyLoss(date, s.setup.trainerId ?? rec?.trainerId ?? getDailyInfo(date).trainerId, forfeitResultFromSave(s));
      clearSavedBattle(s.setup.saveKey);
    }
  }, [info, accountPending, official, userId, oldest]);

  const team = useGeneratedTeam(info?.settings ?? null, info?.teamSeed ?? null);
  const [leadChoice, setLeadIndex] = useState(0);
  const [setup, setSetup] = useState<BattleSetup | null>(null);
  const [active, setActive] = useState<{ date: string; trainerId: string; lead: number } | null>(null);
  const [inBattle, setInBattle] = useState(false);

  // An official attempt keeps the lead it was registered with.
  const registeredLead = record?.status === 'in-progress' ? record.official?.lead : undefined;
  const leadIndex = registeredLead ?? leadChoice;

  const refreshDate = useCallback(() => {
    setRollover((n) => n + 1);
    void refresh();
  }, [refresh]);
  const onRollover = useCallback(() => {
    setLeadIndex(0);
    setNotice(null);
    refreshDate();
  }, [refreshDate]);
  // Anchor to the displayed date. Recomputing the next midnight on every tick never reaches zero.
  const midnight = info ? Date.parse(`${info.date}T00:00:00Z`) : 0;
  const nextDailyMs = useCallback(() => midnight + 86_400_000 - Date.now(), [midnight]);
  const graceMs = useCallback(() => midnight + SUBMIT_GRACE_HOURS * 3_600_000 - Date.now(), [midnight]);

  /** The in-progress attempt whose battle is gone (storage cleared elsewhere): giving it up records a loss. */
  const giveUpMissingAttempt = useCallback(() => {
    if (!info || !trainer) return;
    const result = forfeitResult({ mode: 'daily', trainerId: trainer.id, playerTeam: team.sets, opponentTeam: trainer.team, turns: 0 });
    if (official) {
      void submitDaily({ date: info.date, lead: leadIndex, inputLog: [], result }).then(report);
      return;
    }
    finalizeDailyLoss(info.date, trainer.id, result);
  }, [info, trainer, team.sets, official, submitDaily, leadIndex, report]);

  const start = useCallback(async () => {
    if (!info || !trainer || !team.sets.length || cannotStart) return;
    let lead = leadIndex;
    if (official) {
      // Register the official attempt first; starting again (another device, lost save) returns the same attempt.
      setBusy(true);
      setNotice(null);
      const res = await startDaily(info.date, leadIndex);
      setBusy(false);
      if (!res.ok) {
        setNotice({ tone: 'error', text: res.error });
        return;
      }
      if (res.attempt.status !== 'in_progress') return; // already finished: the page now shows the result
      lead = res.attempt.lead;
    } else {
      const now = new Date().toISOString();
      const existing = getDailyRecord(info.date);
      if (existing?.status === 'in-progress' && !getSavedBattle(dailySaveKey(info.date))) {
        // One official attempt: an attempt whose battle no longer exists cannot be restarted.
        giveUpMissingAttempt();
        return;
      }
      saveDailyRecord({
        date: info.date,
        trainerId: trainer.id,
        status: 'in-progress',
        startedAt: existing?.status === 'in-progress' ? existing.startedAt : now,
      });
    }
    const next = buildDailySetup({
      info,
      trainer,
      teamSets: team.sets,
      lead,
      playerName: settings.playerName,
      saveKey: dailySaveKey(info.date, userId),
    });
    setActive({ date: info.date, trainerId: trainer.id, lead });
    setSetup(next);
    setInBattle(true);
  }, [info, trainer, team.sets, leadIndex, settings.playerName, giveUpMissingAttempt, cannotStart, official, startDaily, userId]);

  const resume = useCallback(
    (s: SavedBattle) => {
      if (!info || accountPending) return;
      const date = s === previousSave ? previousDate : info.date;
      if (!date || s.setup.saveKey !== dailySaveKey(date, userId)) return;
      const attempt = getDailyRecord(date);
      if (attempt?.status !== 'in-progress' || (official && !attempt.official)) return;
      setActive({ date, trainerId: attempt.trainerId, lead: attempt.official?.lead ?? leadIndex });
      setSetup(s.setup);
      setInBattle(true);
    },
    [info, accountPending, previousDate, previousSave, userId, official, leadIndex],
  );

  const onFinish = useCallback(
    (r: BattleResult, meta: BattleFinishMeta) => {
      const date = active?.date ?? info?.date;
      const trainerId = active?.trainerId ?? r.trainerId ?? info?.trainerId;
      if (date && official) {
        const lead = active?.lead ?? getDailyRecord(date)?.official?.lead ?? leadIndex;
        clearSavedBattle(dailySaveKey(date, userId));
        void submitDaily({ date, lead, inputLog: meta.inputLog, result: r }).then(report);
      } else if (date && trainerId) {
        recordBattleResult(r, { dailyDate: date });
        const existing = getDailyRecord(date);
        saveDailyRecord({
          date,
          trainerId,
          status: r.won ? 'won' : 'lost',
          result: r,
          startedAt: existing?.startedAt ?? r.finishedAt,
        });
        clearSavedBattle(dailySaveKey(date));
      }
      setInBattle(false);
      setSetup(null);
    },
    [active, info, official, userId, leadIndex, submitDaily, report],
  );

  /**
   * Leaving mid-battle keeps the save for resuming. A signed-out battle that never started (left while loading, or a
   * failed boot) frees the attempt; an official attempt stays registered and can be replayed from turn 1.
   */
  const onExit = useCallback(() => {
    if (!official && active && !getSavedBattle(dailySaveKey(active.date)) && getDailyRecord(active.date)?.status === 'in-progress') {
      clearDailyRecord(active.date);
    }
    setInBattle(false);
    setSetup(null);
  }, [active, official]);

  /** Discarding the saved daily battle is a forfeit: the attempt is recorded as a loss. */
  const onDiscard = useCallback(
    (s: SavedBattle) => {
      const key = s.setup.saveKey ?? '';
      if (official) {
        const date = OFFICIAL_SAVE_KEY_RE.exec(key)?.[1] ?? info?.date;
        if (date) {
          const lead = getDailyRecord(date)?.official?.lead ?? leadIndex;
          void submitDaily({ date, lead, inputLog: s.serialized.inputLog, result: forfeitResultFromSave(s) }).then(report);
        }
        return;
      }
      const date = DAILY_SAVE_KEY_RE.exec(key)?.[1] ?? info?.date;
      const trainerId = s.setup.trainerId ?? info?.trainerId;
      if (date && trainerId) finalizeDailyLoss(date, trainerId, forfeitResultFromSave(s));
    },
    [info, official, leadIndex, submitDaily, report],
  );

  const streak = effectiveDailyStreak(stats);

  if (!info || !trainer) {
    return (
      <div className="flex justify-center py-20">
        <Spinner size={40} label="Loading today's challenge…" />
      </div>
    );
  }

  const header = (
    <>
      <ModeHeader
        kicker="Daily challenge"
        title={`${info.date} UTC`}
        description="Everyone gets the same opponent, the same six Pokémon and the same battle seed today. One official attempt — make it count."
        aside={<Countdown getMs={nextDailyMs} onElapsed={onRollover} />}
      />
      {previousSave && previous?.status === 'in-progress' && previous.official ? (
        <Panel title="Yesterday’s official attempt" light>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Countdown prefix="Time left to finish" getMs={graceMs} onElapsed={refreshDate} />
            <Button variant="primary" onClick={() => resume(previousSave)}>Resume yesterday’s battle</Button>
          </div>
        </Panel>
      ) : null}
    </>
  );

  if (inBattle && setup) {
    return (
      <div className="space-y-4">
        <BattleHost setup={setup} onFinish={onFinish} onExit={onExit} />
      </div>
    );
  }

  const noticeLine = notice ? (
    <p role={notice.tone === 'error' ? 'alert' : 'status'} className={notice.tone === 'error' ? 'text-sm font-bold text-accent' : 'text-sm text-muted'}>
      {notice.text}
    </p>
  ) : null;
  const leaderboardHref = info.date === record?.date || !record ? '/leaderboard' : `/leaderboard?date=${record.date}`;

  const finished = record && (record.status === 'won' || record.status === 'lost');
  if (finished) {
    const result = record.result;
    const recordTrainer = getTrainer(record.trainerId) ?? trainer;
    const trainerName = `${recordTrainer.title} ${recordTrainer.name}`;
    return (
      <div className="space-y-6">
        {header}
        <OfficialStatus record={record} signedOutWithAccounts={account.enabled && account.status === 'signed-out'} />
        {noticeLine}
        {result ? (
          <ResultCard
            result={result}
            trainer={recordTrainer}
            title={result.won ? 'Daily complete — Victory!' : 'Daily complete'}
            stats={[
              { label: 'Daily streak', value: streak },
              { label: 'Total wins', value: stats.wins },
              { label: 'Win rate', value: `${winRate(stats)}%` },
            ]}
            actions={
              <>
                <Button href="/battle" variant="primary">
                  Free Battle
                </Button>
                {account.enabled ? <Button href={leaderboardHref} variant="secondary">Leaderboard</Button> : null}
                <Button href="/boss-rush" variant="secondary">
                  Boss Rush
                </Button>
                <Button href="/stats" variant="ghost">
                  Statistics
                </Button>
              </>
            }
          >
            <ShareResult text={buildShareText({ date: record.date, trainerName, result, streak })} className="pt-2" />
          </ResultCard>
        ) : (
          <Panel title="Daily complete" light>
            <p className="font-pixel text-2xl leading-tight">
              You already played today&apos;s challenge against {trainerName}: <span className={record.status === 'won' ? 'text-green' : 'text-accent'}>{record.status === 'won' ? 'WIN' : 'LOSS'}</span>.
            </p>
            <p className="mt-2 text-sm text-muted">Come back after the countdown for a new challenger.</p>
            {account.enabled ? (
              <div className="mt-4">
                <Button href={leaderboardHref} variant="secondary" size="sm">Leaderboard</Button>
              </div>
            ) : null}
          </Panel>
        )}
        <DailyFootnote official={official} />
      </div>
    );
  }

  const inProgress = record?.status === 'in-progress';
  const canStart = hydrated && !team.loading && !team.error && team.sets.length > 0 && !cannotStart && !busy;
  const trainerName = `${trainer.title} ${trainer.name}`;
  const discardWarning = `Giving up records today's attempt against ${trainerName} as a loss. There is only one official attempt per day.`;

  const primaryAction =
    inProgress && saved ? (
      <Button variant="primary" size="xl" block onClick={() => resume(saved)}>
        Resume Daily Battle
      </Button>
    ) : inProgress && official ? (
      <Button variant="primary" size="xl" block onClick={() => void start()} disabled={!canStart} loading={busy}>
        Replay from turn 1
      </Button>
    ) : inProgress ? (
      <Button variant="danger" size="xl" block onClick={giveUpMissingAttempt} disabled={!canStart}>
        Give up today&apos;s attempt
      </Button>
    ) : (
      <Button variant="primary" size="xl" block onClick={() => void start()} disabled={!canStart} loading={busy}>
        Start Daily Battle
      </Button>
    );

  return (
    <div className="space-y-6">
      {header}
      {inProgress && saved ? (
        <ResumeBanner saved={saved} onResume={resume} onDiscard={onDiscard} discardLabel="Give up" discardWarning={discardWarning} />
      ) : null}
      {inProgress && !saved && official ? (
        <Panel title="Official attempt in progress" light>
          <p className="text-sm">
            Your attempt is registered on the server, but its battle is not saved in this browser (it was started on another
            device or the save was cleared). Replay it from turn 1 with the same lead, or give up and record a loss against {trainerName}.
          </p>
          <div className="mt-3">
            <Button variant="danger" size="sm" onClick={giveUpMissingAttempt} disabled={!canStart}>
              Give up today&apos;s attempt
            </Button>
          </div>
        </Panel>
      ) : inProgress && !saved ? (
        <Panel title="Attempt in progress" light>
          <p className="text-sm">
            Today&apos;s attempt was started but its saved battle is no longer in this browser, so it cannot be resumed. One
            official attempt per day: giving it up records a loss against {trainerName}.
          </p>
        </Panel>
      ) : null}
      {noticeLine}
      <OpponentCard
        trainer={trainer}
        kicker="Today's challenger"
        wins={stats.trainersDefeated[trainer.id]}
        aside={
          <>
            <Badge tone={inProgress ? 'yellow' : official ? 'green' : 'outline'} className="justify-center">
              {inProgress ? 'Attempt in progress' : official ? 'Official attempt' : 'Not played yet'}
            </Badge>
            {primaryAction}
            {cannotStart ? (
              <p className="text-center text-xs text-muted">
                {account.status === 'unreachable' ? 'Cannot reach the server to check your sign-in.' : 'Checking your sign-in…'}
              </p>
            ) : account.enabled && !official && !inProgress ? (
              <p className="text-center text-xs text-muted">
                Playing signed out: not on the leaderboard. <Link href="/signin?next=/daily" className="underline">Sign in</Link> to make it official.
              </p>
            ) : null}
            {streak > 0 ? <p className="text-center font-pixel text-lg leading-none text-muted">Streak: {streak} 🔥</p> : null}
          </>
        }
      />
      <TeamPreview
        title="Today's team"
        sets={team.sets}
        roles={team.roles}
        leadIndex={leadIndex}
        onLeadChange={setLeadIndex}
        disabled={registeredLead !== undefined}
        loading={team.loading || !hydrated}
        error={team.error}
        onRetry={team.retry}
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">
              Same six for everyone today (seed <code className="font-pixel text-base">{info.teamSeed}</code>). Only your lead is up to you.
            </p>
            {inProgress && saved ? (
              <Button variant="primary" size="lg" onClick={() => resume(saved)}>
                Resume Daily Battle
              </Button>
            ) : inProgress ? null : (
              <Button variant="primary" size="lg" onClick={() => void start()} disabled={!canStart} loading={busy}>
                Start Daily Battle
              </Button>
            )}
          </div>
        }
      />
      <DailyFootnote official={official} />
    </div>
  );
}

/** Verification state of a finished Daily, for a signed-in player's official attempt. */
function OfficialStatus({ record, signedOutWithAccounts }: { record: DailyRecord; signedOutWithAccounts: boolean }) {
  const o = record.official;
  if (!o) {
    return signedOutWithAccounts ? (
      <p className="text-sm text-muted">
        Played signed out, so this result stays in this browser and is not on the leaderboard.
      </p>
    ) : null;
  }
  if (o.status === 'pending') {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone="yellow">Verifying…</Badge>
        <span className="text-sm text-muted">The server is replaying your battle.</span>
      </div>
    );
  }
  if (o.status === 'won' || o.status === 'lost') {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Badge tone="green">Verified ✓</Badge>
        {o.rank ? (
          <span className="font-pixel text-xl leading-none">
            Rank #{o.rank}
            {o.players ? ` of ${o.players}` : ''} today
          </span>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Badge tone="accent">Not verified</Badge>
      <span className="text-sm text-muted">
        {o.status === 'abandoned' ? 'The attempt was not finished in time.' : o.rejectReason ?? 'The server could not verify this battle.'} It counts
        as a loss and is not on the leaderboard.
      </span>
    </div>
  );
}

function DailyFootnote({ official }: { official: boolean }) {
  return (
    <p className="text-center text-xs text-muted">
      {official
        ? 'Signed in: your Daily result is verified on the server and counts toward the leaderboard, your streak and statistics.'
        : 'Daily results count toward your streak and statistics. Free Battle and Boss Rush never touch the daily record.'}
    </p>
  );
}
