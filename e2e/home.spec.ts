import { getTrainer } from '@/data/trainers';
import { getDailyInfo } from '@/lib/game/daily';
import { utcDateKey } from '@/lib/util/seed';
import { expect, test } from './fixtures';

test("home shows today's challenger", async ({ page }) => {
  const before = utcDateKey();
  await page.goto('/');

  const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: "Today's challenger" }) });
  const dateBadge = panel.getByText(/^\d{4}-\d{2}-\d{2} UTC$/);
  await expect(dateBadge).toBeVisible();
  const date = ((await dateBadge.textContent()) ?? '').replace(' UTC', '');
  // The page reads the clock after hydration; accept either side of a UTC midnight crossed meanwhile.
  expect([before, utcDateKey()]).toContain(date);

  const trainer = getTrainer(getDailyInfo(date).trainerId)!;
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText(trainer.name);
  await expect(panel.getByRole('link', { name: trainer.name, exact: true })).toHaveAttribute('href', `/trainers/${trainer.id}`);
  await expect(panel.getByText(trainer.signature, { exact: true })).toBeVisible();

  // The call to action leads to the same trainer on the Daily page.
  await panel.getByRole('link', { name: 'Start daily battle' }).click();
  await expect(page).toHaveURL(/\/daily$/);
  await expect(page.getByLabel(`Opponent: ${trainer.title} ${trainer.name}`)).toBeVisible();
});
