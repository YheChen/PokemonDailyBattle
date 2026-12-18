import { bossRushOrder, getTrainer } from '@/data/trainers';
import { Battle } from './battle';
import { expect, test } from './fixtures';

test('boss rush starts a battle against the first trainer', async ({ page }) => {
  const battle = new Battle(page);
  const first = bossRushOrder()[0];
  await page.goto('/boss-rush');
  await page.getByRole('button', { name: 'Start Boss Rush' }).click();

  await expect(page.getByRole('heading', { level: 1, name: /^Stage 1 of \d+$/ })).toBeVisible();
  await expect(page.getByLabel(`Opponent: ${first.title} ${first.name}`)).toBeVisible();
  await page.getByRole('button', { name: 'Start stage 1' }).click();

  await battle.waitForCommand();
  expect(await battle.turnNumber()).toBe(1);
  await expect(page.getByText(`vs ${first.title} ${first.name}`)).toBeVisible();
});

test('custom battle starts with the chosen trainer and format', async ({ page }) => {
  const battle = new Battle(page);
  const leon = getTrainer('leon')!;
  await page.goto('/custom');
  await page.getByLabel('Trainer', { exact: true }).selectOption(leon.id);
  await page.getByRole('radio', { name: 'Gen 9 only (no Megas / Z-Moves)' }).click();
  await page.getByRole('button', { name: 'Generate team →' }).click();

  await expect(page.getByRole('heading', { level: 1, name: `vs ${leon.name}` })).toBeVisible();
  await expect(page.getByText('Gen 9 only (no Megas / Z-Moves) · level')).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Your team — choose a lead' }).getByRole('radio')).toHaveCount(6);
  await page.getByRole('button', { name: 'Start Battle' }).click();

  await battle.waitForCommand();
  expect(await battle.turnNumber()).toBe(1);
  await expect(page.getByText(`vs ${leon.title} ${leon.name}`)).toBeVisible();
});
