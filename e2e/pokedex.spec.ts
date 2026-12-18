import { expect, test } from './fixtures';

test('pokédex search finds garchomp and its detail page renders', async ({ page }) => {
  await page.goto('/pokedex');
  await page.getByRole('searchbox', { name: 'Search' }).fill('garchomp');

  const result = page.locator('a[href="/pokedex/garchomp"]');
  await expect(result).toBeVisible();
  await expect(result).toContainText('#0445');
  await expect(page.getByText('1 Pokémon', { exact: true })).toBeVisible();
  await result.click();

  await expect(page).toHaveURL(/\/pokedex\/garchomp$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Garchomp' })).toBeVisible();
  await expect(page.locator('header').getByText('#0445', { exact: true })).toBeVisible();
  for (const panel of ['Base stats', 'Abilities', 'Evolution', 'Forms']) {
    await expect(page.getByRole('heading', { name: panel, exact: true })).toBeVisible();
  }
  // Species data comes from PokéAPI, answered here by the stub in fixtures.ts for dex number 445.
  await expect(page.getByText('E2E Pokémon #445')).toBeVisible();
  await expect(page.getByText('Pokédex entry served by the end-to-end PokéAPI stub.')).toBeVisible();

  await page.getByRole('tab', { name: /^Moves \(\d+\)$/ }).click();
  await expect(page.getByRole('heading', { name: 'Learnset', exact: true })).toBeVisible();
  await expect(page.getByRole('table').getByRole('row', { name: /Earthquake/ })).toBeVisible();
});
