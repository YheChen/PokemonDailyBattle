import { Battle } from './battle';
import { expect, test } from './fixtures';

/**
 * Screenshots of the battle screen at the first command prompt of a pinned Daily battle: the same trainer,
 * teams and battle seed on every run. Sprites are the stub pixel, so what gets compared is the layout around
 * them: HP boxes, dialogue box, menus and footer.
 *
 * Fonts and anti-aliasing differ between operating systems, so the baselines are Linux screenshots made in
 * CI's Playwright container, and these tests only run when E2E_VISUAL=1 (CI sets it). README.md explains how
 * to regenerate them.
 */
test.describe('battle screen', { tag: '@visual' }, () => {
  test.skip(process.env.E2E_VISUAL !== '1', 'Set E2E_VISUAL=1 to compare screenshots (the baselines are made on Linux in CI)');

  test('looks the same at the first command prompt', async ({ page }) => {
    const battle = new Battle(page);
    await page.clock.setFixedTime(new Date('2026-01-01T12:00:00Z'));
    await page.goto('/daily');
    await page.getByRole('button', { name: 'Start Daily Battle' }).first().click();
    await battle.waitForCommand();
    await page.evaluate(() => document.fonts.ready);

    await expect(battle.screen).toHaveScreenshot('battle-screen.png', { animations: 'disabled', scale: 'css' });
  });
});
