import { beforeAll, describe, expect, it } from 'vitest';
import { RandomAgent } from '@/lib/battle';
import { playDaily, tamperedAt, type PlayedDaily } from '../testing/dailyRun';
import { parseSubmitBody } from './submission';
import { replayDailyRun, type DailyClaim } from './verify';

const DATE = '2026-12-18';

function claimOf(p: PlayedDaily): DailyClaim {
  return { won: p.result.won, turns: p.result.turns, pokemonLeft: p.result.playerRemaining };
}

describe('Daily replay verification', () => {
  let genuine: PlayedDaily;
  beforeAll(async () => {
    genuine = await playDaily(DATE, { lead: 2, name: 'Ash', seed: '11,22,33,44' });
  });

  it('accepts a genuine seeded battle and reproduces its result (the player name does not matter)', async () => {
    expect(genuine.choices.length).toBeGreaterThan(5);
    expect(genuine.choices.every((c) => /^(move|switch) /.test(c))).toBe(true);
    const verdict = await replayDailyRun({ date: DATE, lead: 2, choices: genuine.choices, forfeited: false }, claimOf(genuine));
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.won).toBe(genuine.result.won);
    expect(verdict.turns).toBe(genuine.result.turns);
    expect(verdict.pokemonLeft).toBe(genuine.result.playerRemaining);
    expect(verdict.opponentLeft).toBe(genuine.result.opponentRemaining);
    expect(verdict.trainerId).toBe(genuine.result.trainerId);
    expect(verdict.ms).toBeLessThan(15_000);
  });

  it('accepts slot-numbered choices too (what the battle UI sends before the engine normalizes them)', async () => {
    const played = await playDaily(DATE, { lead: 0, seed: '5,6,7,8' });
    expect(played.rawChoices).toHaveLength(played.choices.length);
    expect(played.rawChoices.some((c) => /^move [1-4]$/.test(c))).toBe(true);
    const verdict = await replayDailyRun({ date: DATE, lead: 0, choices: played.rawChoices, forfeited: false }, claimOf(played));
    expect(verdict.ok).toBe(true);
  });

  it('rejects a choice the engine refuses, pointing at it', async () => {
    const k = Math.floor(genuine.choices.length / 2);
    const choices = genuine.choices.map((c, i) => (i === k ? 'move splash' : c));
    const verdict = await replayDailyRun({ date: DATE, lead: 2, choices, forfeited: false }, claimOf(genuine));
    expect(verdict).toMatchObject({ ok: false, reason: 'choice-refused', index: k });
  });

  it('rejects a run with one legal choice changed (the battle diverges)', async () => {
    let rejected = 0;
    for (const k of [1, Math.floor(genuine.choices.length / 3), Math.floor(genuine.choices.length / 2)]) {
      const choices = await tamperedAt(genuine, k);
      if (!choices) continue;
      const verdict = await replayDailyRun({ date: DATE, lead: 2, choices, forfeited: false }, claimOf(genuine));
      expect(verdict.ok).toBe(false);
      rejected++;
    }
    expect(rejected).toBeGreaterThan(0);
  });

  it('rejects a truncated run (the battle does not end) and extra choices after the end', async () => {
    const truncated = await replayDailyRun({ date: DATE, lead: 2, choices: genuine.choices.slice(0, -1), forfeited: false }, null);
    expect(truncated).toMatchObject({ ok: false, reason: 'not-ended' });
    const extra = await replayDailyRun({ date: DATE, lead: 2, choices: [...genuine.choices, 'move 1'], forfeited: false }, null);
    expect(extra).toMatchObject({ ok: false, reason: 'extra-choices', index: genuine.choices.length });
  });

  it('rejects a claimed result that differs from the replay', async () => {
    const flipped = { ...claimOf(genuine), won: !genuine.result.won };
    expect(await replayDailyRun({ date: DATE, lead: 2, choices: genuine.choices, forfeited: false }, flipped)).toMatchObject({
      ok: false,
      reason: 'result-mismatch',
    });
    const fewerTurns = { ...claimOf(genuine), turns: genuine.result.turns - 1 };
    expect(await replayDailyRun({ date: DATE, lead: 2, choices: genuine.choices, forfeited: false }, fewerTurns)).toMatchObject({
      ok: false,
      reason: 'result-mismatch',
    });
  });

  it('rejects the same choices submitted for another date or another lead', async () => {
    const otherDate = await replayDailyRun({ date: '2026-12-19', lead: 2, choices: genuine.choices, forfeited: false }, claimOf(genuine));
    expect(otherDate.ok).toBe(false);
    const otherLead = await replayDailyRun({ date: DATE, lead: 0, choices: genuine.choices, forfeited: false }, claimOf(genuine));
    expect(otherLead.ok).toBe(false);
  });

  it('ignores forged opponent moves: a run played against a different p2 does not verify', async () => {
    // The client controlled p2 (here a random agent instead of the trainer AI): its p1 choices only make sense
    // against those p2 moves, and the server replays them against the real AI.
    const forged = await playDaily(DATE, { lead: 2, seed: '11,22,33,44', opponent: new RandomAgent() });
    const verdict = await replayDailyRun({ date: DATE, lead: 2, choices: forged.choices, forfeited: false }, claimOf(forged));
    expect(verdict.ok).toBe(false);
  });

  it('verifies a forfeit at the point it was declared, and refuses a forfeit after the end', async () => {
    const quitter = await playDaily(DATE, { lead: 1, seed: '3,1,4,1', forfeitAfter: 4 });
    expect(quitter.forfeited).toBe(true);
    const verdict = await replayDailyRun({ date: DATE, lead: 1, choices: quitter.choices, forfeited: true }, { won: false });
    expect(verdict).toMatchObject({ ok: true, won: false });
    if (verdict.ok) expect(verdict.result.forfeited).toBe(true);
    // Without the forfeit flag the same choices leave the battle running.
    expect(await replayDailyRun({ date: DATE, lead: 1, choices: quitter.choices, forfeited: false }, null)).toMatchObject({
      ok: false,
      reason: 'not-ended',
    });
    expect(await replayDailyRun({ date: DATE, lead: 2, choices: genuine.choices, forfeited: true }, null)).toMatchObject({
      ok: false,
      reason: 'forfeit-after-end',
    });
  });
});

describe('Daily submission parsing', () => {
  const base = { date: DATE, lead: 0, choices: ['move 1', 'switch 2', 'move gigadrain', 'move 3 terastallize', 'move dragondance mega'] };

  it('accepts the documented shape', () => {
    expect(parseSubmitBody({ ...base, forfeited: false, claim: { won: true, turns: 12, pokemonLeft: 3 } })).toMatchObject({ ok: true });
  });

  it('refuses opponent lines and any extra field', () => {
    expect(parseSubmitBody({ ...base, inputLog: ['>p2 move 1'] })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, p2: ['move 1'] })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, choices: ['move 1', '>p2 move 1'] })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, choices: ['p2 move 1'] })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, choices: ['move 1\n>p2 move 1'] })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, claim: { won: true, opponentChoices: [] } })).toMatchObject({ ok: false });
  });

  it('refuses malformed dates, leads and choices', () => {
    expect(parseSubmitBody({ ...base, date: '2026-02-30' })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, date: '18/12/2026' })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, lead: 6 })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, lead: 1.5 })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, choices: ['switch 7'] })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, choices: ['forcewin p1'] })).toMatchObject({ ok: false });
    expect(parseSubmitBody({ ...base, choices: new Array(1501).fill('move 1') })).toMatchObject({ ok: false });
  });
});
