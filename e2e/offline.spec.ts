import { expect, test } from '@playwright/test';
import { Battle, savedChoices } from './battle';
import { E2E_SETTINGS } from './fixtures';

test.use({ serviceWorkers: 'allow' });

test('a first visit caches enough to start a battle and play a turn offline', async ({ context, page }) => {
  // Context routes also catch requests made by the service worker itself.
  await context.route('https://play.pokemonshowdown.com/**', (route) => route.abort());
  await page.goto('/');
  await page.evaluate(async (settings) => {
    localStorage.setItem('pc:settings', JSON.stringify(settings));
    await navigator.serviceWorker.ready;
  }, E2E_SETTINGS);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);

  await context.setOffline(true);
  const response = await page.goto('/battle?trainer=cynthia');
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(page.getByText('Offline · battles still work')).toBeVisible();
  await page.getByRole('button', { name: 'Start Battle' }).click();
  const battle = new Battle(page);
  await battle.waitForCommand();
  await expect(battle.screen).toHaveAttribute('data-engine', 'worker');
  await battle.useFirstMove();
  await battle.settle();
  expect((await savedChoices(page, 'free'))[0]).toMatch(/^>p1 move /);
});
