import { getTrainer } from '@/data/trainers';
import { getDailyInfo } from '@/lib/game/daily';
import { Battle } from './battle';
import { expect, test } from './fixtures';

/**
 * The daily trainer and team depend on the UTC date, so the page clock is pinned to keep this test the
 * same every day. Some days' teams make the page wider than a phone (see layout.spec.ts); this day's
 * team does not.
 */
const DAILY_DATE = '2026-01-01';

test('daily: start, leave mid-battle, resume is offered, giving up records a loss', async ({ page }) => {
  const battle = new Battle(page);
  await page.clock.setFixedTime(new Date(`${DAILY_DATE}T12:00:00Z`));
  await page.goto('/daily');

  await expect(page.getByRole('heading', { level: 1, name: `${DAILY_DATE} UTC` })).toBeVisible();
  const trainer = getTrainer(getDailyInfo(DAILY_DATE).trainerId)!;
  await expect(page.getByLabel(`Opponent: ${trainer.title} ${trainer.name}`)).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Your team — choose a lead' }).getByRole('radio')).toHaveCount(6);

  await test.step('start the daily battle', async () => {
    await page.getByRole('button', { name: 'Start Daily Battle' }).first().click();
    await battle.waitForCommand();
    await expect(page.getByText(`vs ${trainer.title} ${trainer.name}`)).toBeVisible();
  });

  await test.step('Exit battle → Leave keeps the attempt resumable', async () => {
    await page.getByRole('button', { name: 'Exit battle' }).click();
    const leave = page.getByRole('dialog', { name: 'Leave the battle?' });
    await expect(leave).toContainText('Your progress is saved');
    await leave.getByRole('button', { name: 'Leave', exact: true }).click();

    await expect(page.getByRole('region', { name: 'Battle in progress' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Resume Daily Battle' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start Daily Battle' })).toHaveCount(0);
  });

  await test.step('Give up records the attempt as a loss', async () => {
    await page.getByRole('region', { name: 'Battle in progress' }).getByRole('button', { name: 'Give up', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Give up?' });
    await expect(confirm).toContainText('as a loss');
    await confirm.getByRole('button', { name: 'Give up', exact: true }).click();

    await expect(page.getByRole('heading', { name: 'Daily complete' })).toBeVisible();
    await expect(page.getByText(`You forfeited against ${trainer.name}.`)).toBeVisible();
    await expect(page.getByRole('button', { name: /Daily Battle/ })).toHaveCount(0);

    await page.goto('/stats');
    const rows = page.getByRole('table').getByRole('row');
    await expect(rows).toHaveCount(2);
    for (const text of ['Daily', trainer.name, 'Lost', '(forfeit)']) await expect(rows.nth(1)).toContainText(text);
  });
});

test('daily: an open page rolls over at UTC midnight', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-01-01T23:59:59Z'));
  await page.goto('/daily');
  await expect(page.getByRole('heading', { level: 1, name: '2026-01-01 UTC' })).toBeVisible();
  await page.clock.setFixedTime(new Date('2026-01-02T00:00:01Z'));
  await expect(page.getByRole('heading', { level: 1, name: '2026-01-02 UTC' })).toBeVisible();
  await expect(page.getByRole('timer')).toContainText('23h 59m 59s');
});
