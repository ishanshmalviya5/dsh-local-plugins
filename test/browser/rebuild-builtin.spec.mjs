// A damaged registry is rebuilt while a built-in override is live: the card still
// says Applied, and Unlink puts the original package back.
import { test, expect } from '@playwright/test';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate, openLocalPlugins, openSettings } from './settings.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const NAME = '@deepseek-ai/dsh-time-context';

test('a rebuilt registry still shows a live built-in plugin as Applied, and Unlink works', async ({ page }) => {
  expect(url && home, 'run through test/browser/run.mjs').toBeTruthy();
  const settings = await openLocalPlugins(page);
  await migrate(page, settings, NAME);
  await settings.getByRole('button', { name: 'Apply', exact: true }).click({ timeout: 60_000 });
  await page.getByRole('dialog').last().getByRole('button', { name: /^(Confirm|Apply|Continue|OK)/ }).click();
  await expect(settings.getByRole('button', { name: 'Unlink (restore original)' })).toBeVisible({ timeout: 90_000 });

  const file = join(home, 'local-plugins', 'registry.json');
  const { core } = JSON.parse(readFileSync(file, 'utf8')).plugins[NAME];
  writeFileSync(file, '{oops');
  await page.reload();
  await page.getByRole('dialog', { name: 'Get started' }).getByRole('button', { name: 'Close' }).click();
  await openSettings(page);
  await settings.getByRole('button', { name: 'Repair installation' }).first().click();

  await page.getByRole('dialog', { name: 'The registry was damaged and has been rebuilt' }).getByRole('button', { name: 'OK' }).click({ timeout: 60_000 });
  await expect(settings.getByTestId(`lp-card-${NAME}`).getByText('Applied', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Unlink (restore original)' }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: /^(Confirm|Unlink|Continue|OK)/ }).click();
  await expect(settings.getByRole('button', { name: 'Apply', exact: true })).toBeVisible({ timeout: 90_000 });
  expect(lstatSync(core.path).isSymbolicLink()).toBe(false);
  expect(existsSync(join(core.path, 'package.json'))).toBe(true);
});
