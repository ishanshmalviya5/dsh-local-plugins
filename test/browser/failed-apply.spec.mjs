// An Apply that fails after dsh was re-linked (this file's dsh web runs with
// LPM_FAIL_AT=linked, see run.mjs): the card, Unlink and Delete follow what dsh uses.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;
const NAME = 'dsh-jev-decide';

const spec = () => JSON.parse(readFileSync(join(home, 'profiles', 'lpm-test', 'package.json'), 'utf8')).dependencies?.[NAME];

test('a failed Apply that already re-linked dsh shows Applied and can be unlinked', async ({ page }) => {
  expect(home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  execFileSync(dshBin, ['plugin', '--profile', 'lpm-test', 'add', NAME], { env: { ...process.env, DSH_HOME: home }, stdio: 'pipe' });
  const original = spec();

  const settings = await openLocalPlugins(page);

  await settings.getByRole('button', { name: '+ Add' }).click();
  const add = page.getByRole('dialog').last();
  await add.getByText(NAME).first().click();
  await add.getByRole('button', { name: 'Migrate to local' }).click();

  await settings.getByRole('button', { name: 'Apply', exact: true }).click({ timeout: 60_000 });
  await expect(settings.getByText('injected failure at "linked"').first()).toBeVisible({ timeout: 60_000 });
  expect(spec()).toContain('link:');

  await expect(settings.getByText('Applied', { exact: true })).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Delete…' })).toHaveCount(0);

  await settings.getByRole('button', { name: 'Unlink (restore original)' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: /^(Confirm|Unlink|Continue|OK)/ }).click();
  await expect(settings.getByRole('button', { name: 'Apply', exact: true })).toBeVisible({ timeout: 60_000 });
  expect(spec()).toBe(original);
});
