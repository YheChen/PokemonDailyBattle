import { getTrainer } from '@/data/trainers';
import { getDailyInfo } from '@/lib/game/daily';
import { utcDateKey } from '@/lib/util/seed';
import { expect, test } from './fixtures';

test("home shows today's challenger", async ({ page }) => {
  // Today's real challenger. The home page re-reads the clock every second and the Daily page reads it again, so
  // the page clock is pinned to now: a UTC midnight crossed mid-test would otherwise change the trainer.
  const now = new Date();
  await page.clock.setFixedTime(now);
  const date = utcDateKey(now);
  const trainer = getTrainer(getDailyInfo(date).trainerId)!;
  await page.goto('/');

  const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: "Today's challenger" }) });
  await expect(panel.getByText(/^\d{4}-\d{2}-\d{2} UTC$/)).toHaveText(`${date} UTC`);
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText(trainer.name);
  await expect(panel.getByRole('link', { name: trainer.name, exact: true })).toHaveAttribute('href', `/trainers/${trainer.id}`);
  await expect(panel.getByText(trainer.signature, { exact: true })).toBeVisible();

  // The call to action leads to the same trainer on the Daily page, where today's team renders.
  await panel.getByRole('link', { name: 'Start daily battle' }).click();
  await expect(page).toHaveURL(/\/daily$/);
  await expect(page.getByLabel(`Opponent: ${trainer.title} ${trainer.name}`)).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Your team — choose a lead' }).getByRole('radio')).toHaveCount(6);
});
