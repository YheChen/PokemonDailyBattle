'use client';
import { useMemo, useState } from 'react';
import { accountApi } from '@/lib/account/client';
import { DISPLAY_NAME_MAX, normalizeDisplayName } from '@/lib/account/displayName';
import type { AccountState } from '@/lib/account/types';
import { DEFAULT_SETTINGS, getLocalStats } from '@/lib/storage';
import { useSettings } from '@/lib/storage/useStorage';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';

export const INPUT_CLASS =
  'w-full rounded-ds border-2 border-border bg-surface-2 px-3 py-2 text-sm font-bold text-text shadow-[inset_2px_2px_0_rgba(255,255,255,0.1),inset_-2px_-2px_0_rgba(0,0,0,0.3)] hover:border-border-light';

/**
 * First sign-in: pick the public trainer name and choose whether this browser's signed-out record joins the
 * account. Closing it just postpones the question to the next visit.
 */
export function OnboardingDialog({ userId, suggestedName, onDone }: { userId: string; suggestedName: string; onDone: (state: AccountState) => void }) {
  const settings = useSettings();
  const local = useMemo(() => getLocalStats(), []);
  const hasLocal = local.totalBattles > 0 || local.bestBossRush > 0;
  const fromSettings = settings.playerName !== DEFAULT_SETTINGS.playerName && normalizeDisplayName(settings.playerName).ok;
  const [name, setName] = useState(fromSettings ? settings.playerName : suggestedName);
  const [importLocal, setImportLocal] = useState(hasLocal);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(true);

  async function save() {
    const check = normalizeDisplayName(name);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setBusy(true);
    setError(null);
    const res = await accountApi.onboard(check.name, importLocal && hasLocal ? { stats: local } : null, userId);
    setBusy(false);
    if (res.ok) onDone(res.data.state);
    else setError(res.error.error);
  }

  return (
    <Modal
      open={open}
      onClose={() => setOpen(false)}
      title="Welcome, Trainer!"
      footer={
        <>
          <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
            Later
          </Button>
          <Button variant="primary" onClick={save} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor="onboard-name" className="text-xs font-extrabold uppercase tracking-wide text-muted">
            Trainer name on leaderboards
          </label>
          <input
            id="onboard-name"
            type="text"
            value={name}
            maxLength={DISPLAY_NAME_MAX}
            autoComplete="nickname"
            onChange={(e) => setName(e.target.value)}
            className={INPUT_CLASS}
          />
          <p className="text-xs text-muted">Public. Your sign-in name and email are never shown.</p>
        </div>
        {hasLocal ? (
          <label className="flex items-start gap-3 rounded-ds border-2 border-border bg-surface-2 p-3 text-sm">
            <input type="checkbox" className="mt-1 size-4" checked={importLocal} onChange={(e) => setImportLocal(e.target.checked)} />
            <span>
              <span className="font-bold">Import this browser&apos;s record</span>: {local.totalBattles} battles, {local.wins} wins
              {local.bestBossRush ? `, Boss Rush best ${local.bestBossRush}` : ''}. Daily streaks are not imported: leaderboard
              streaks count server-verified Dailies only. Your signed-out data stays in this browser either way.
            </span>
          </label>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm font-bold text-accent">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
