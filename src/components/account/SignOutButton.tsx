'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { useAccount } from './AccountProvider';

export function SignOutButton() {
  const { signOut } = useAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function leave() {
    setBusy(true);
    setError(await signOut());
    setBusy(false);
  }

  return (
    <>
      <Button variant="ghost" size="sm" loading={busy} onClick={() => void leave()}>
        Sign out
      </Button>
      {error ? <p role="alert" className="text-sm font-bold text-accent">{error}</p> : null}
    </>
  );
}
