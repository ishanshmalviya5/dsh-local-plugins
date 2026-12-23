// On the first start after a dsh upgrade a third-party plugin is back to stock, and the
// page says so. My commits stay.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { applyMine, recordOlderDsh, registry, startDsh } from './next-start.mjs';
import { openLocalPlugins } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const PLUGIN = 'dsh-jev-decide';
const children = [];
test.afterAll(() => Promise.all(children.map((c) => stopGroup(c))));

test('after a dsh upgrade a third-party plugin is back to stock', async ({ page }) => {
  execFileSync(process.env.DSH_BROWSER_DSH_BIN, ['plugin', '--profile', 'lpm-test', 'add', PLUGIN], { env: process.env, stdio: 'pipe' });
  await page.goto(process.env.DSH_BROWSER_URL);
  await applyMine(page, PLUGIN);
  const applied = registry().plugins[PLUGIN].deployedSha;
  recordOlderDsh();

  const settings = await openLocalPlugins(page, await startDsh(children));
  await expect(settings.getByTestId('lp-notice').filter({ hasText: 'back to stock' })).toContainText(PLUGIN, { timeout: 90_000 });
  const card = settings.getByTestId(`lp-card-${PLUGIN}`);
  await expect(card.getByText('Not applied', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
  expect(registry().plugins[PLUGIN].deployedSha).toBe(applied);
});
