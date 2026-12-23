// Local Plugins applies a committed change to itself, and refuses one that would break it.
import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commit, git, openLocalPlugins } from './settings.mjs';

const NAME = 'dsh-local-plugins';
const repo = () => join(process.env.DSH_BROWSER_HOME, 'local-plugins', NAME);
const append = (line) => {
  const file = join(repo(), 'lib', 'index.js');
  writeFileSync(file, `${readFileSync(file, 'utf8')}${line}\n`);
};

test('Local Plugins commits and applies its own change, and refuses a broken one', async ({ page }) => {
  const settings = await openLocalPlugins(page);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  await expect(card).toBeVisible({ timeout: 30_000 });

  append('// mine');
  await commit(page, card, NAME);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(card.getByTestId('lp-running')).toContainText(`running ${git(repo(), 'rev-parse', 'HEAD').slice(0, 12)}`, { timeout: 90_000 });
  const running = await card.getByTestId('lp-running').textContent();

  append('missing();');
  await commit(page, card, NAME);
  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await expect(page.getByTestId('lp-op')).toContainText('would leave you without a working Local Plugins', { timeout: 90_000 });
  await expect(card.getByTestId('lp-running')).toContainText(running.split(' · ')[0]);
  await expect(card.getByRole('button', { name: /Unlink/ })).toHaveCount(0);
});
