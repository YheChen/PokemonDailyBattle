'use client';
import Link from 'next/link';
import { useAccount } from './AccountProvider';

/** Nav entry: "Sign in" when signed out, the trainer name (to Settings › Account) when signed in. */
export function AccountNavButton({ className }: { className?: string }) {
  const account = useAccount();
  if (!account.enabled || account.status === 'loading' || account.status === 'disabled') return null;
  if (account.status === 'signed-in' && account.state) {
    return (
      <Link href="/settings#account" className={className ?? 'btn btn-ghost btn-sm max-w-40'} title="Your account">
        <span className="truncate">{account.state.profile.displayName}</span>
      </Link>
    );
  }
  if (account.status === 'unreachable') return null;
  return (
    <Link href="/signin" className={className ?? 'btn btn-secondary btn-sm'}>
      Sign in
    </Link>
  );
}
