// Unlink of a built-in plugin when the original cannot be put back (no backup and
// the release cannot be downloaded): it fails and dsh keeps the package it has.
import { test, expect } from '@playwright/test';
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate, openLocalPlugins } from './settings.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const NAME = '@deepseek-ai/dsh-time-context';

test('a built-in plugin that cannot be restored stays in place and Applied', async ({ page }) => {
  expect(url && home, 'run through test/browser/run.mjs').toBeTruthy();
  const settings = await openLocalPlugins(page, url);
  await migrate(page, settings, NAME);
  await settings.getByRole('button', { name: 'Apply', exact: true }).click({ timeout: 60_000 });
  await page.getByRole('dialog').last().getByRole('button', { name: /^(Confirm|Apply|Continue|OK)/ }).click();
  await expect(settings.getByRole('button', { name: 'Unlink (restore original)' })).toBeVisible({ timeout: 90_000 });

  const file = join(home, 'local-plugins', 'registry.json');
  const registry = JSON.parse(readFileSync(file, 'utf8'));
  const { core } = registry.plugins[NAME];
  rmSync(core.backup, { recursive: true });
  core.originalVersion = '0.0.0-unpublished'; // the download fails, as it would offline
  writeFileSync(file, JSON.stringify(registry));

  await settings.getByRole('button', { name: 'Unlink (restore original)' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: /^(Confirm|Unlink|Continue|OK)/ }).click();
  await expect(settings.getByText('Unlink failed').first()).toBeVisible({ timeout: 90_000 });
  await expect(settings.getByText('Applied', { exact: true })).toBeVisible();
  expect(lstatSync(core.path).isSymbolicLink()).toBe(true);
  expect(existsSync(join(core.path, 'package.json'))).toBe(true);
});
