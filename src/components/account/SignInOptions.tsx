'use client';
import { useState } from 'react';
import { devSignIn, signInWith } from '@/lib/account/client';
import { Button } from '@/components/ui/Button';
import { Panel } from '@/components/ui/Panel';
import { useAccount, type ProviderInfo } from './AccountProvider';
import { INPUT_CLASS } from './OnboardingDialog';

export function SignInOptions({ providers, devLogin, next, error }: { providers: ProviderInfo[]; devLogin: boolean; next: string; error: string | null }) {
  const account = useAccount();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(error ? 'Sign-in did not complete. Try again.' : null);
  const [devName, setDevName] = useState('Dev Player');

  if (account.status === 'signed-in' && account.state) {
    return (
      <Panel title="Signed in" light>
        <p className="text-sm">
          You are signed in as <span className="font-bold">{account.state.profile.displayName}</span>.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button href={next} variant="primary" size="sm">
            Continue
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void account.signOut()}>
            Sign out
          </Button>
        </div>
      </Panel>
    );
  }

  async function go(provider: string) {
    setBusy(provider);
    setMessage(null);
    const err = await signInWith(provider, next);
    if (err) {
      setMessage(err);
      setBusy(null);
    }
  }

  async function dev() {
    setBusy('dev');
    const err = await devSignIn(devName);
    if (err) {
      setMessage(err);
      setBusy(null);
    } else {
      window.location.assign(next);
    }
  }

  return (
    <Panel title="Choose a sign-in" light>
      <div className="flex flex-col gap-3 sm:max-w-sm">
        {providers.map((p) => (
          <Button key={p.id} variant="primary" block loading={busy === p.id} disabled={!!busy} onClick={() => void go(p.id)}>
            Continue with {p.label}
          </Button>
        ))}
        {devLogin ? (
          <form
            className="mt-2 space-y-2 rounded-ds border-2 border-dashed border-border p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void dev();
            }}
          >
            <label htmlFor="dev-name" className="text-xs font-extrabold uppercase tracking-wide text-muted">
              Local test player (dev server only)
            </label>
            <input id="dev-name" className={INPUT_CLASS} value={devName} onChange={(e) => setDevName(e.target.value)} />
            <Button type="submit" variant="secondary" size="sm" loading={busy === 'dev'} disabled={!!busy}>
              Sign in as test player
            </Button>
          </form>
        ) : null}
        {message ? (
          <p role="alert" className="text-sm font-bold text-accent">
            {message}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
