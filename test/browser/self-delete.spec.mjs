// Delete Local Plugins: the trash location is shown first, the other plugin goes back
// to stock, and every repo keeps its commits in the trash.
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalPlugins } from './settings.mjs';
import { NAME, addPlugin, commitEdit, createOrigin, git, repo, spec } from './features.mjs';

const SELF = 'dsh-local-plugins';
const root = () => join(process.env.DSH_BROWSER_HOME, 'local-plugins');
const profileSpec = () => JSON.parse(readFileSync(join(process.env.DSH_BROWSER_HOME, 'profiles', 'lpm-test', 'package.json'), 'utf8')).dependencies?.[SELF];

test('Delete Local Plugins returns plugins to stock and moves the repos to the trash', async ({ page }) => {
  createOrigin();
  const settings = await openLocalPlugins(page);
  const card = await addPlugin(page, settings);
  const sha = commitEdit();
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(card.getByTestId('lp-running')).toBeVisible({ timeout: 90_000 });
  expect(spec()).toContain('link:');

  await settings.getByTestId(`lp-delete-${SELF}`).click();
  const dialog = page.getByRole('dialog', { name: 'Delete Local Plugins entirely?' });
  await expect(dialog.getByTestId('lp-delete-trash')).toHaveText(join(root(), '.trash'));
  await page.getByTestId('lp-delete-input').fill(SELF);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();

  await expect(settings.getByTestId('lp-notice')).toContainText(`${SELF} was deleted`, { timeout: 90_000 });
  await expect(settings.locator('[data-testid^="lp-card-"]')).toHaveCount(0);
  expect(spec()).not.toContain('link:');
  expect(profileSpec()).toBeUndefined();
  expect(existsSync(repo())).toBe(false);
  const [moved] = readdirSync(join(root(), '.trash'));
  expect(git(join(root(), '.trash', moved, NAME), 'rev-parse', 'local')).toBe(sha);
  expect(existsSync(join(root(), '.trash', moved, SELF, '.git'))).toBe(true);
});
