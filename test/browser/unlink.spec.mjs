// Unlink of an installed plugin: dsh gets its original spec and code back, and the local repo stays.
import { test, expect } from '@playwright/test';
import { migrate, openLocalPlugins } from './settings.mjs';
import { NAME, EDITED, STOCK, commitEdit, expectRunning, git, installInDsh, installed, repo, spec } from './features.mjs';

test('Unlink restores the original plugin and keeps the local repo', async ({ page, browser }) => {
  installInDsh();
  const original = spec();
  const settings = await openLocalPlugins(page);
  await migrate(page, settings, NAME);
  const card = page.getByTestId(`lp-card-${NAME}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  const sha = commitEdit();
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(card.getByTestId('lp-running')).toBeVisible({ timeout: 60_000 });
  await expectRunning(browser, EDITED);

  await card.getByRole('button', { name: 'Unlink (restore original)' }).click();
  await page.getByRole('dialog', { name: `Unlink ${NAME} and restore the original?` }).getByRole('button', { name: /^(Confirm|Unlink|Continue|OK)/ }).click();

  await expect(card.getByRole('button', { name: 'Apply', exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(card.getByText('Not applied', { exact: true })).toBeVisible();
  expect(spec()).toBe(original);
  expect(installed()).not.toContain('with my edit');
  expect(git(repo(), 'rev-parse', 'local')).toBe(sha);
  await expectRunning(browser, STOCK);
});
