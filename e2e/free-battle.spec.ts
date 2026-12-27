import { Battle, savedChoices } from './battle';
import { expect, test } from './fixtures';

/**
 * One battle from team preview to the stats page. The steps depend on each other (the reload resumes the
 * battle the earlier steps played), so they are one test.
 */
test('free battle: lead, fight, switch, resume after reload, forfeit, stats', async ({ page }) => {
  test.slow();
  const battle = new Battle(page);
  let lead = '';

  await test.step('team preview shows six Pokémon and the lead can change', async () => {
    await page.goto('/battle?trainer=cynthia');
    await expect(page.getByRole('heading', { name: 'vs Cynthia' })).toBeVisible();
    const cards = page.getByRole('radiogroup', { name: 'Your team — choose a lead' }).getByRole('radio');
    await expect(cards).toHaveCount(6);
    await expect(cards.first()).toHaveAttribute('aria-checked', 'true');

    await cards.nth(2).click();
    await expect(cards.nth(2)).toHaveAttribute('aria-checked', 'true');
    await expect(cards.first()).toHaveAttribute('aria-checked', 'false');
    lead = ((await cards.nth(2).getAttribute('aria-label')) ?? '').replace(/ \(lead\)$/, '');
    const picker = page.getByRole('radiogroup', { name: 'Choose your lead Pokémon' });
    await expect(picker.getByRole('radio', { checked: true })).toHaveAccessibleName(`${lead} (lead)`);
  });

  await test.step('Start Battle reaches "What will X do?" with the chosen lead', async () => {
    await page.getByRole('button', { name: 'Start Battle' }).click();
    const active = await battle.waitForCommand();
    // The battle shows the base species ("Rotom" for a Rotom-Wash lead).
    expect(lead.startsWith(active), `"${active}" should be the chosen lead ${lead}`).toBe(true);
    expect(await battle.turnNumber()).toBe(1);
    await expect(page.getByText('vs Champion Cynthia')).toBeVisible();
  });

  await test.step('FIGHT uses a move', async () => {
    const active = await battle.waitForCommand();
    const move = await battle.useFirstMove();
    const replacements = await battle.settle();

    expect(await battle.turnNumber()).toBe(2);
    expect(await savedChoices(page, 'free')).toEqual([
      expect.stringMatching(/^>p1 move \S/),
      ...replacements.map(() => expect.stringMatching(/^>p1 switch \S/)),
    ]);
    if (replacements.length === 0) {
      // Nothing forced a switch (Cynthia's team cannot phaze), so the same Pokémon is still in, and it spent PP on
      // the move. The one move that can fail here before spending PP is Focus Punch, which loses focus when
      // Spiritomb hits first (Spiritomb cannot flinch, sleep, paralyse or confuse).
      expect(await battle.waitForCommand()).toBe(active);
      if (move.pp !== null && move.name !== 'Focus Punch') expect(await battle.ppOf(move.name)).toBeLessThan(move.pp);
    }
  });

  await test.step('POKÉMON switches to a benched Pokémon', async () => {
    const turn = await battle.turnNumber();
    const logged = (await savedChoices(page, 'free')).length;
    const target = await battle.switchToFirstHealthy();
    const replacements = await battle.settle();

    expect(await battle.turnNumber()).toBeGreaterThan(turn);
    // This step's choices end with the switch to the chosen party slot, then any replacements that turn forced.
    const choices = (await savedChoices(page, 'free')).slice(logged);
    expect(choices.slice(-1 - replacements.length)).toEqual([
      `>p1 switch ${target.slot + 1}`,
      ...replacements.map(() => expect.stringMatching(/^>p1 switch \S/)),
    ]);
    if (replacements.length === 0) expect(await battle.waitForCommand()).toBe(target.name);
  });

  await test.step('a reload mid-battle offers Resume and resumes the same turn', async () => {
    const active = await battle.waitForCommand();
    const turn = await battle.turnNumber();
    const hp = (await battle.playerHpBox.textContent()) ?? '';
    const choices = await savedChoices(page, 'free');

    await page.reload();
    const banner = page.getByRole('region', { name: 'Battle in progress' });
    await expect(banner).toContainText('vs Champion Cynthia');
    await banner.getByRole('button', { name: 'Resume battle' }).click();

    expect(await battle.waitForCommand()).toBe(active);
    await expect(battle.dialogue).toContainText('Battle resumed.');
    await expect(page.getByText('Resumed', { exact: true })).toBeVisible();
    expect(await battle.turnNumber()).toBe(turn);
    await expect(battle.playerHpBox).toHaveText(hp);
    expect(await savedChoices(page, 'free')).toEqual(choices);
  });

  await test.step('forfeit shows the result card', async () => {
    await battle.forfeit();
    await expect(battle.result).toContainText('YOU GAVE UP');
    await expect(battle.result).toContainText('Champion Cynthia');
    await battle.continueFromResult();

    await expect(page.getByText('You forfeited against Cynthia.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Battle again (new team)' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rematch (same team)' })).toBeVisible();
    expect(await page.evaluate(() => window.localStorage.getItem('pc:battle:free'))).toBeNull();
  });

  await test.step('/stats lists the battle after a reload', async () => {
    await page.goto('/stats');
    await page.reload();
    const rows = page.getByRole('table').getByRole('row');
    await expect(rows).toHaveCount(2);
    const row = rows.nth(1);
    for (const text of ['Free Battle', 'Cynthia', 'Lost', '(forfeit)']) await expect(row).toContainText(text);
  });
});
