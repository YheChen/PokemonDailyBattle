'use client';
import { useState } from 'react';
import { DISPLAY_NAME_MAX } from '@/lib/account/displayName';
import { SignOutButton } from './SignOutButton';
import { Button } from '@/components/ui/Button';
import { Panel } from '@/components/ui/Panel';
import { useAccount } from './AccountProvider';
import { INPUT_CLASS } from './OnboardingDialog';

/** Settings › Account: trainer name and sign-out while signed in, a sign-in link otherwise. */
export function AccountPanel() {
  const account = useAccount();
  if (!account.enabled) return null;
  return (
    <Panel title="Account">
      <div id="account" className="scroll-mt-24">
        {account.status === 'signed-in' && account.state ? (
          <SignedIn key={`${account.userId}:${account.state.profile.displayName}`} />
        ) : account.status === 'loading' ? (
          <p className="text-sm text-muted">Checking your sign-in…</p>
        ) : account.status === 'unreachable' ? (
          <p className="text-sm text-muted">Unable to check your sign-in. Reconnect to manage your account.</p>
        ) : (
          <div className="space-y-3 text-sm">
            <p>
              Optional. Sign in to put your Daily results on the leaderboard (each one is verified by replaying it on the
              server) and to keep your stats across devices. Playing signed out works exactly as before.
            </p>
            <Button href="/signin" variant="primary" size="sm">
              Sign in
            </Button>
          </div>
        )}
      </div>
    </Panel>
  );
}

function SignedIn() {
  const account = useAccount();
  const current = account.state?.profile.displayName ?? '';
  const [name, setName] = useState(current);
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    const error = await account.rename(name);
    setBusy(false);
    setMessage(error ? { tone: 'error', text: error } : { tone: 'ok', text: 'Saved.' });
  }

  return (
    <div className="space-y-4">
      <form
        className="flex flex-col gap-1.5 sm:max-w-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label htmlFor="account-name" className="text-xs font-extrabold uppercase tracking-wide text-muted">
          Trainer name on leaderboards
        </label>
        <div className="flex gap-2">
          <input
            id="account-name"
            type="text"
            value={name}
            maxLength={DISPLAY_NAME_MAX}
            onChange={(e) => {
              setName(e.target.value);
              setMessage(null);
            }}
            className={INPUT_CLASS}
          />
          <Button type="submit" variant="secondary" size="sm" loading={busy} disabled={name.trim() === current}>
            Save
          </Button>
        </div>
        {message ? (
          <p role="status" className={message.tone === 'ok' ? 'text-xs text-green' : 'text-xs font-bold text-accent'}>
            {message.text}
          </p>
        ) : null}
      </form>
      <p className="text-sm text-muted">
        Signed in: your statistics and official Daily results are stored with your account. This browser&apos;s
        signed-out record is kept separately and comes back when you sign out.
      </p>
      <SignOutButton />
    </div>
  );
}
