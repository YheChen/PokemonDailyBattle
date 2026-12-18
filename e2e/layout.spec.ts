import { expect, test } from './fixtures';

/**
 * Known bug, kept as a ready-made regression test: a team card titled "Name (Species-Forme)", such as
 * "Thundurus (Thundurus-Therian)", is wider than a 375px screen. The page then scrolls sideways and
 * bottom-sheet dialogs hang off its right edge. Drop the `test.fixme` line once the team grid stops
 * overflowing on phones.
 */
test('team cards fit the screen when a Pokémon has a forme name', async ({ page, isMobile }) => {
  test.fixme(isMobile, 'Team cards with a forme name overflow a 375px screen');

  await page.clock.setFixedTime(new Date('2026-01-04T12:00:00Z'));
  await page.goto('/daily');
  const cards = page.getByRole('radiogroup', { name: 'Your team — choose a lead' }).getByRole('radio');
  await expect(cards).toHaveCount(6);
  // That day's team includes Thundurus-Therian, shown as "Thundurus (Thundurus-Therian)".
  await expect(cards.getByRole('heading', { name: /\(\S+-\S+\)$/ }).first()).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'the page is wider than the screen').toBe(0);
});
