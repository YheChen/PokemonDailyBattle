import { Battle, savedChoices } from '../battle';
import { expect, test } from '../fixtures';

test('the server verifies a resumed worker battle and keeps it separate from signed-out play', async ({ page }) => {
  const battle = new Battle(page);
  const nav = page.getByRole('navigation', { name: 'Primary' });
  const publicName = 'River Trainer';
  const localStats = JSON.stringify({ totalBattles: 2, wins: 2, losses: 0 });

  await test.step('sign in locally, choose a public name and import the existing record', async () => {
    await page.goto('/signin?next=/daily');
    await expect(nav.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await page.evaluate((stats) => localStorage.setItem('pc:stats', stats), localStats);
    await page.getByLabel('Local test player').fill('Private Player');
    await page.getByRole('button', { name: 'Sign in as test player' }).click();
    const dialog = page.getByRole('dialog', { name: 'Welcome, Trainer!' });
    await dialog.getByLabel('Trainer name on leaderboards').fill(publicName);
    await expect(dialog.getByRole('checkbox', { name: /Import this browser/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(nav.getByRole('link', { name: publicName })).toBeVisible();
  });

  // Use the server's actual UTC day. A fixed browser clock would disagree with the start endpoint.
  const lead = 2;
  const cards = page.getByRole('radiogroup', { name: 'Your team — choose a lead' }).getByRole('radio');
  await cards.nth(lead).click();
  await expect(cards.nth(lead)).toBeChecked();
  const [start] = await Promise.all([
    page.waitForResponse('**/api/daily/start'),
    page.getByRole('button', { name: 'Start Daily Battle' }).first().click(),
  ]);
  expect(start.status()).toBe(201);
  expect(start.request().headers()['x-expected-user-id']).toBeTruthy();
  const { attempt } = await start.json();
  expect(attempt).toMatchObject({ lead, status: 'in_progress' });

  await battle.settle();
  await expect(battle.screen).toHaveAttribute('data-engine', 'worker');
  await battle.useFirstMove();
  await battle.settle();
  const turn = await battle.turnNumber();
  const saveKey = await page.locator('[data-mode="daily"][data-save-key]').getAttribute('data-save-key');
  expect(saveKey).toMatch(/^daily-\d{4}-\d{2}-\d{2}-.+$/);
  const choices = (await savedChoices(page, saveKey!)).map((line) => line.slice('>p1 '.length));
  expect(choices).toContainEqual(expect.stringMatching(/^move /));

  await test.step('resume the same turn, then submit the saved player choices for verification', async () => {
    // Simulate an interrupted account lookup. A remembered player may still resume the saved game.
    await page.route('**/api/account', (route) => route.abort('aborted'));
    await page.reload();
    await page.getByRole('button', { name: 'Resume Daily Battle' }).first().click();
    await battle.waitForCommand();
    await expect(battle.screen).toHaveAttribute('data-engine', 'worker');
    await expect(battle.dialogue).toContainText('Battle resumed.');
    expect(await battle.turnNumber()).toBe(turn);
    await battle.forfeit();
    await page.route('**/api/daily/submit', (route) => route.abort('aborted'), { times: 1 });
    await battle.continueFromResult();
    await expect(page.getByText(/Your result is saved in this browser/)).toBeVisible();

    // A new page must recover the choices from the outbox and verify them for the same user.
    await page.unroute('**/api/account');
    const [submit] = await Promise.all([
      page.waitForResponse('**/api/daily/submit'),
      page.reload(),
    ]);
    expect(submit.request().postDataJSON()).toMatchObject({ date: attempt.date, lead, choices, forfeited: true });
    expect(submit.request().headers()['x-expected-user-id']).toBe(start.request().headers()['x-expected-user-id']);
    expect(submit.status()).toBe(200);
    expect(await submit.json()).toMatchObject({
      attempt: { status: 'lost', lead, forfeited: true, turns: turn },
      standing: { rank: 1, players: 1 },
      stats: { totalBattles: 3, wins: 2, losses: 1 },
    });
    await expect(page.getByText('Verified ✓', { exact: true })).toBeVisible();
    await expect(page.getByText('Rank #1 of 1 today')).toBeVisible();

    // Reopening a completed Daily must not replace its lead or credit a second result.
    const repeat = await page.request.post('/api/daily/start', { data: { date: attempt.date, lead: 0 } });
    expect(repeat.status()).toBe(200);
    expect(await repeat.json()).toMatchObject({ created: false, attempt: { lead, status: 'lost' } });
    const duplicate = await page.request.post('/api/daily/submit', { data: submit.request().postDataJSON() });
    expect(duplicate.status()).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: 'closed' });
  });

  await test.step('only the chosen name is public and signing out restores the local record', async () => {
    await page.goto(`/leaderboard?date=${attempt.date}`);
    const row = page.getByRole('row').filter({ hasText: publicName });
    await expect(row).toContainText('(you)');
    await expect(row).toContainText('Forfeit');
    await expect(page.getByRole('main')).not.toContainText('Private Player');
    await nav.getByRole('link', { name: publicName }).click();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(nav.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await page.goto('/daily');
    await expect(page.getByText(/Playing signed out/)).toBeVisible();
    await page.setViewportSize({ width: 375, height: 812 });
    await nav.getByRole('button', { name: 'Open menu' }).click();
    const menu = page.getByRole('dialog', { name: 'Navigation menu' });
    await expect(menu.getByRole('link', { name: 'Sign in' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Leaderboard' })).toBeVisible();
    await menu.getByRole('button', { name: 'Close menu' }).click();
    await expect(page.getByRole('button', { name: 'Start Daily Battle' }).first()).toBeEnabled();
    expect(await page.evaluate(() => localStorage.getItem('pc:stats'))).toBe(localStats);
    expect(await page.evaluate((date) => localStorage.getItem(`pc:daily:${date}`), attempt.date)).toBeNull();
  });
});
