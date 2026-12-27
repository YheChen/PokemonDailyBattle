import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests (`npm run e2e`) run against the production build: `npm run build` first, then Playwright
 * starts `next start` on E2E_PORT. Set E2E_BASE_URL to test a server that is already running (a preview
 * deployment, say) instead; no local server is started then.
 */
const CI = !!process.env.CI;
// An empty variable counts as unset: a CI step that passes an undefined variable along sets it to ''.
const PORT = Number(process.env.E2E_PORT || 3210);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  throw new Error(`E2E_PORT must be a port number, not "${process.env.E2E_PORT}"`);
}
const EXTERNAL_URL = process.env.E2E_BASE_URL || undefined;
const BASE_URL = EXTERNAL_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  // Screenshots differ by OS, so baselines carry the platform; the committed ones are Linux, made in CI.
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}-{projectName}-{platform}{ext}',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: CI ? 2 : undefined,
  timeout: 60_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: { maxDiffPixelRatio: 0.002 },
  },
  reporter: CI ? [['github'], ['list'], ['html', { open: 'never' }]] : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    // Keep the CDN and API stubs in fixtures.ts in control. The offline test opts back in.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'], viewport: { width: 375, height: 812 }, deviceScaleFactor: 2 },
    },
  ],
  webServer: EXTERNAL_URL
    ? undefined
    : {
        command: `npm run start -- --port ${PORT}`,
        url: BASE_URL,
        reuseExistingServer: false,
        timeout: 120_000,
        stdout: 'ignore',
        stderr: 'pipe',
      },
});
