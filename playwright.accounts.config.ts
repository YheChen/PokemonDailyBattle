import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

// DEV_LOGIN exists only under next dev. Always start our own loopback servers, even when a preview
// URL or database credentials have been configured for the regular suite.
const dbPort = 54339;
const appPort = 3211;
const baseURL = `http://127.0.0.1:${appPort}`;

export default defineConfig({
  testDir: './e2e/accounts',
  testMatch: '**/*.account.ts',
  forbidOnly: !!process.env.CI,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 45_000 },
  outputDir: 'test-results/accounts',
  use: {
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
    baseURL,
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'npm run db:dev',
      env: { DEV_DB_PORT: String(dbPort) },
      port: dbPort,
      reuseExistingServer: false,
    },
    {
      command: `npm run dev -- --hostname 127.0.0.1 --port ${appPort}`,
      url: `${baseURL}/signin`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        DATABASE_URL: `postgresql://postgres@127.0.0.1:${dbPort}/postgres`,
        DATABASE_POOL_MAX: '1',
        POSTGRES_URL: '',
        DEV_LOGIN: '1',
        BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
        BETTER_AUTH_URL: baseURL,
        NEXT_PUBLIC_BETTER_AUTH_URL: baseURL,
        AUTH_ALLOWED_HOSTS: '',
        GITHUB_CLIENT_ID: '',
        GITHUB_CLIENT_SECRET: '',
        GOOGLE_CLIENT_ID: '',
        GOOGLE_CLIENT_SECRET: '',
        DISCORD_CLIENT_ID: '',
        DISCORD_CLIENT_SECRET: '',
        NEXT_TELEMETRY_DISABLED: '1',
      },
    },
  ],
});
