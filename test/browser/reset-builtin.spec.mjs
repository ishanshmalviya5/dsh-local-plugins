// On the first start after a dsh upgrade a built-in plugin is the one dsh ships again.
import { test, expect } from '@playwright/test';
import { lstatSync } from 'node:fs';
import { applyMine, recordOlderDsh, registry, startDsh } from './next-start.mjs';
import { openLocalPlugins } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const NAME = '@deepseek-ai/dsh-time-context';
const children = [];
test.afterAll(() => Promise.all(children.map((c) => stopGroup(c))));

test('after a dsh upgrade a built-in plugin is the shipped one again', async ({ page }) => {
  await page.goto(process.env.DSH_BROWSER_URL);
  await applyMine(page, NAME);
  const { core } = registry().plugins[NAME];
  expect(lstatSync(core.path).isSymbolicLink()).toBe(true);
  recordOlderDsh();

  const settings = await openLocalPlugins(page, await startDsh(children));
  await expect(settings.getByTestId('lp-notice').filter({ hasText: 'back to stock' })).toContainText(NAME, { timeout: 90_000 });
  await expect(settings.getByTestId(`lp-card-${NAME}`).getByText('Not applied', { exact: true })).toBeVisible();
  expect(lstatSync(core.path).isSymbolicLink()).toBe(false);
});
