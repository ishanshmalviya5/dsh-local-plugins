// Delete while dsh still uses the plugin although the record says "not applied"
// (as after a registry rebuild): refused, the card offers Unlink, dsh stays loadable.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate, openLocalPlugins } from './settings.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;
const NAME = 'dsh-jev-decide';

const profile = join(home ?? '', 'profiles', 'lpm-test');
const spec = () => JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).dependencies?.[NAME];
const loads = () => existsSync(join(profile, 'node_modules', NAME, 'package.json'));

test('Delete of a plugin dsh still uses is refused, and Unlink then Delete works', async ({ page }) => {
  expect(url && home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  execFileSync(dshBin, ['plugin', '--profile', 'lpm-test', 'add', NAME], { env: { ...process.env, DSH_HOME: home }, stdio: 'pipe' });
  const original = spec();

  const settings = await openLocalPlugins(page, url);
  await migrate(page, settings, NAME);
  await settings.getByRole('button', { name: 'Apply', exact: true }).click({ timeout: 60_000 });
  await expect(settings.getByRole('button', { name: 'Unlink (restore original)' })).toBeVisible({ timeout: 60_000 });

  const file = join(home, 'local-plugins', 'registry.json');
  const registry = JSON.parse(readFileSync(file, 'utf8'));
  registry.plugins[NAME].applied = false; // the record falls behind what dsh uses
  writeFileSync(file, JSON.stringify(registry));

  const deletePlugin = async () => {
    await settings.getByTestId(`lp-delete-${NAME}`).click({ timeout: 30_000 });
    await page.getByTestId('lp-delete-input').fill(NAME);
    await page.getByRole('dialog').last().getByRole('button', { name: 'Delete', exact: true }).click();
  };
  await deletePlugin();
  await expect(settings.getByText(`${NAME} is still applied. Unlink it first`).first()).toBeVisible({ timeout: 60_000 });
  expect(loads()).toBe(true);
  await expect(settings.getByRole('button', { name: 'Delete…' })).toHaveCount(0);

  await settings.getByRole('button', { name: 'Unlink (restore original)' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: /^(Confirm|Unlink|Continue|OK)/ }).click();
  await expect(settings.getByRole('button', { name: 'Apply', exact: true })).toBeVisible({ timeout: 60_000 });
  expect(spec()).toBe(original);

  await deletePlugin();
  await expect(settings.getByRole('button', { name: 'Apply', exact: true })).toHaveCount(0, { timeout: 60_000 });
  expect(loads()).toBe(true);
});
