import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { getTrainer } from '@/data/trainers';
import { Shell } from '@/components/layout/Shell';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Heading } from '@/components/ui/Heading';
import { Panel } from '@/components/ui/Panel';
import { cn } from '@/components/ui/cn';
import { addDaysKey } from '@/lib/account/dates';
import { getDailyInfo } from '@/lib/game/daily';
import { isDateKey } from '@/lib/game/dailyBattle';
import { accountsConfigured, getSessionUser } from '@/lib/server/auth';
import { getDb } from '@/lib/server/db';
import { getDailyBoard, getStreakBoard, type DailyBoard, type StreakRow } from '@/lib/server/leaderboard';
import { utcDateKey } from '@/lib/util/seed';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Leaderboard',
  description: "Today's Daily Challenge leaderboard and the longest daily win streaks, from server-verified results.",
};

/** The first date with a Daily on the leaderboard (accounts launch); earlier days have no official attempts. */
const EARLIEST = '2026-01-01';

type Loaded = { ok: true; board: DailyBoard; streaks: StreakRow[] } | { ok: false; reason: 'disabled' | 'error' };

async function load(date: string, today: string): Promise<Loaded> {
  if (!accountsConfigured()) return { ok: false, reason: 'disabled' };
  try {
    const db = await getDb();
    if (!db) return { ok: false, reason: 'disabled' };
    const viewer = await getSessionUser(await headers());
    const [board, streaks] = await Promise.all([getDailyBoard(db, date, viewer?.id ?? null), getStreakBoard(db, today, viewer?.id ?? null)]);
    return { ok: true, board, streaks };
  } catch (err) {
    console.error('[leaderboard] query failed', err);
    return { ok: false, reason: 'error' };
  }
}

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ date?: string | string[] }> }) {
  const { date: requested } = await searchParams;
  const today = utcDateKey();
  const date = isDateKey(requested) && requested <= today && requested >= EARLIEST ? requested : today;
  const trainer = getTrainer(getDailyInfo(date).trainerId);
  const data = await load(date, today);
  const prev = addDaysKey(date, -1);
  const next = addDaysKey(date, 1);

  return (
    <Shell className="space-y-8">
      <Heading level={1} kicker="Leaderboard" size="lg">
        {date === today ? "Today's Daily" : `Daily ${date}`}
      </Heading>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-muted">
          {date} UTC{trainer ? ` · ${trainer.title} ${trainer.name}` : ''}. Ranked by wins, then fewest turns, then most Pokémon
          left. Every result was verified by replaying the player&apos;s moves against the trainer&apos;s AI on the server.
        </p>
        <nav aria-label="Leaderboard date" className="flex gap-2">
          {prev >= EARLIEST ? (
            <Button href={`/leaderboard?date=${prev}`} variant="ghost" size="sm">
              ← {prev}
            </Button>
          ) : null}
          {date < today ? (
            <Button href={next === today ? '/leaderboard' : `/leaderboard?date=${next}`} variant="ghost" size="sm">
              {next === today ? 'Today' : next} →
            </Button>
          ) : null}
        </nav>
      </div>

      {!data.ok ? (
        <Panel title={data.reason === 'disabled' ? 'No leaderboard yet' : 'Leaderboard unavailable'} light>
          <p className="text-sm">
            {data.reason === 'disabled'
              ? 'Leaderboards need accounts, which are not set up on this server. The Daily Challenge still works signed out.'
              : 'The leaderboard could not be loaded right now. Try again in a moment.'}
          </p>
        </Panel>
      ) : (
        <>
          <DailyTable board={data.board} />
          <StreakTable rows={data.streaks} />
        </>
      )}
      <p className="text-center text-xs text-muted">
        Only official attempts of signed-in players appear here: one per account per day. <Link href="/signin" className="underline">Sign in</Link> to
        join, or play the <Link href="/daily" className="underline">Daily</Link> signed out as before.
      </p>
    </Shell>
  );
}

function DailyTable({ board }: { board: DailyBoard }) {
  const rows = board.viewer ? [...board.rows, board.viewer] : board.rows;
  return (
    <Panel
      title="Daily results"
      actions={
        <span className="text-sm text-muted">
          {board.players} {board.players === 1 ? 'player' : 'players'} · {board.wins} {board.wins === 1 ? 'win' : 'wins'}
        </span>
      }
    >
      {rows.length === 0 ? (
        <p className="text-sm text-muted">No verified results for this day yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[28rem] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="py-2 pr-3">#</th>
                <th scope="col" className="py-2 pr-3">Trainer</th>
                <th scope="col" className="py-2 pr-3">Result</th>
                <th scope="col" className="py-2 pr-3 text-right">Turns</th>
                <th scope="col" className="py-2 text-right">Pokémon left</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr
                  key={`${r.rank}-${r.displayName}-${i}`}
                  className={cn('border-t border-border', r.isViewer && 'bg-yellow/10 font-bold', board.viewer === r && 'border-t-2 border-dashed')}
                  aria-current={r.isViewer ? 'true' : undefined}
                >
                  <td className="py-2 pr-3 font-pixel text-lg leading-none">{r.rank}</td>
                  <td className="py-2 pr-3">
                    {r.displayName}
                    {r.isViewer ? <span className="ml-2 text-xs text-yellow">(you)</span> : null}
                  </td>
                  <td className="py-2 pr-3">
                    <Badge tone={r.won ? 'green' : r.forfeited ? 'outline' : 'accent'}>{r.won ? 'Win' : r.forfeited ? 'Forfeit' : 'Loss'}</Badge>
                  </td>
                  <td className="py-2 pr-3 text-right font-pixel text-lg leading-none">{r.turns}</td>
                  <td className="py-2 text-right font-pixel text-lg leading-none">{r.pokemonLeft}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function StreakTable({ rows }: { rows: StreakRow[] }) {
  return (
    <Panel title="All-time streaks">
      {rows.length === 0 ? (
        <p className="text-sm text-muted">No verified Daily wins yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[22rem] text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-muted">
              <tr>
                <th scope="col" className="py-2 pr-3">#</th>
                <th scope="col" className="py-2 pr-3">Trainer</th>
                <th scope="col" className="py-2 pr-3 text-right">Longest streak</th>
                <th scope="col" className="py-2 text-right">Current</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.rank}-${r.displayName}-${i}`} className={cn('border-t border-border', r.isViewer && 'bg-yellow/10 font-bold')}>
                  <td className="py-2 pr-3 font-pixel text-lg leading-none">{r.rank}</td>
                  <td className="py-2 pr-3">
                    {r.displayName}
                    {r.isViewer ? <span className="ml-2 text-xs text-yellow">(you)</span> : null}
                  </td>
                  <td className="py-2 pr-3 text-right font-pixel text-lg leading-none">{r.longest}</td>
                  <td className="py-2 text-right font-pixel text-lg leading-none">{r.current > 0 ? `${r.current} 🔥` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
