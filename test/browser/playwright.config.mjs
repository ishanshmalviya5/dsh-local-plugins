// Playwright config for the browser suite. Runs against the isolated dsh that
// test/browser/run.mjs starts; one worker, no retries, evidence kept on failure.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.mjs$/,
  outputDir: '../../playwright-results', // repo root, gitignored; lint does not walk it
  workers: 1,
  retries: 0,
  timeout: 90_000,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    viewport: { width: 1400, height: 900 },
  },
});
