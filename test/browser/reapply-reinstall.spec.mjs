// After a reinstall of the same dsh my Running version is switched back on by itself.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyMine, startDsh } from './next-start.mjs';
import { openLocalPlugins } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const PLUGIN = 'dsh-jev-decide';
const children = [];
test.afterAll(() => Promise.all(children.map((c) => stopGroup(c))));

const dsh = (...args) => execFileSync(process.env.DSH_BROWSER_DSH_BIN, ['plugin', '--profile', 'lpm-test', ...args], { env: process.env, stdio: 'pipe' });
const spec = () => JSON.parse(readFileSync(join(process.env.DSH_BROWSER_HOME, 'profiles', 'lpm-test', 'package.json'), 'utf8')).dependencies[PLUGIN];

test('a reinstall switches the Running version back on with no click', async ({ page }) => {
  dsh('add', PLUGIN);
  const original = spec();
  await page.goto(process.env.DSH_BROWSER_URL);
  await applyMine(page, PLUGIN);
  dsh('add', `${PLUGIN}@${original}`); // what a reinstall leaves

  const settings = await openLocalPlugins(page, await startDsh(children));
  await expect(settings.getByTestId('lp-notice').filter({ hasText: 'switched back on' })).toContainText(PLUGIN, { timeout: 90_000 });
  await expect(settings.getByTestId(`lp-card-${PLUGIN}`).getByText('Applied', { exact: true })).toBeVisible();
  await expect(settings.getByTestId('lp-upgrade')).toHaveCount(0);
  expect(spec()).toContain('link:');
});
