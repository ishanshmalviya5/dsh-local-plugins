// Commit from the card: the edit is committed in the local repo and nothing is deployed.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalPlugins } from './settings.mjs';
import { NAME, addPlugin, createOrigin, git, installed, repo } from './features.mjs';

test('Commit records the edits without changing what dsh runs', async ({ page }) => {
  createOrigin();
  const settings = await openLocalPlugins(page);
  const card = await addPlugin(page, settings);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(card.getByTestId('lp-running')).toBeVisible({ timeout: 60_000 });
  const running = git(repo(), 'rev-parse', 'HEAD').slice(0, 12);
  const code = installed();
  writeFileSync(join(repo(), 'notes.txt'), 'edited by hand\n');

  await card.getByRole('button', { name: 'Commit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: `Commit ${NAME}` });
  await dialog.getByPlaceholder('Message (optional)').fill('my note');
  await dialog.getByRole('button', { name: 'Commit', exact: true }).click();

  await expect(page.getByTestId('lp-op')).toContainText(`✔ commit ${NAME}`);
  await expect(card).toContainText('1 newer commit(s) not applied');
  await expect(card.getByTestId('lp-running')).toContainText(`running ${running}`);
  await expect(card).not.toContainText('uncommitted');
  expect(git(repo(), 'log', '-1', '--format=%s')).toBe('my note');
  expect(git(repo(), 'status', '--porcelain')).toBe('');
  expect(installed()).toBe(code);
});
