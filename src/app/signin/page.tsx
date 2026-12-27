import type { Metadata } from 'next';
import { SignInOptions } from '@/components/account/SignInOptions';
import { Shell } from '@/components/layout/Shell';
import { Heading } from '@/components/ui/Heading';
import { Panel } from '@/components/ui/Panel';
import { PROVIDER_LABELS, accountsConfigured, devLoginEnabled, enabledProviders } from '@/lib/server/auth';

export const metadata: Metadata = {
  title: 'Sign in',
  description: 'Optional sign-in for Pokémon Daily Battle: verified Daily results, leaderboards and stats on every device.',
  robots: { index: false },
};

/** Only same-site paths are followed after signing in. */
function safeNext(next: string | string[] | undefined): string {
  if (typeof next === 'string' && next.startsWith('/') && !next.startsWith('//') && !next.includes('\\')) {
    const base = 'https://example.invalid';
    const target = URL.parse(next, base);
    if (target?.origin === base && !target.pathname.startsWith('//')) return next;
  }
  return '/daily';
}

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string | string[]; error?: string | string[] }> }) {
  const { next, error } = await searchParams;
  const configured = accountsConfigured();
  const providers = enabledProviders().map((id) => ({ id, label: PROVIDER_LABELS[id] }));
  return (
    <Shell width="narrow" className="space-y-8">
      <Heading level={1} kicker="Optional" size="lg">
        Sign in
      </Heading>
      {configured ? (
        <SignInOptions providers={providers} devLogin={devLoginEnabled()} next={safeNext(next)} error={typeof error === 'string' ? error : null} />
      ) : (
        <Panel title="Accounts are off" light>
          <p className="text-sm">Sign-in is not set up on this server. Everything still works signed out, saved in this browser.</p>
        </Panel>
      )}
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted">
        <li>Your Daily result goes on the leaderboard after the server replays your moves against the trainer&apos;s AI.</li>
        <li>One official Daily attempt per account per day. Signed-out play stays exactly as it is, in this browser only.</li>
        <li>Leaderboards show the trainer name you choose, never your sign-in name or email.</li>
      </ul>
    </Shell>
  );
}
