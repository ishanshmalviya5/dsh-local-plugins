// Rollback ("Deploy exact commit…"): an older commit goes live again and the newer one is kept.
import { test, expect } from '@playwright/test';
import { openLocalPlugins } from './settings.mjs';
import { NAME, STOCK, addPlugin, commitEdit, createOrigin, expectRunning, git, installed, repo } from './features.mjs';

test('Deploy exact commit rolls dsh back to an earlier commit', async ({ page, browser }) => {
  createOrigin();
  const settings = await openLocalPlugins(page);
  const card = await addPlugin(page, settings);
  const first = git(repo(), 'rev-parse', 'HEAD').slice(0, 12);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(card.getByTestId('lp-running')).toContainText(`running ${first}`, { timeout: 60_000 });
  const second = commitEdit();
  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await expect(card.getByTestId('lp-running')).toContainText(`running ${second.slice(0, 12)}`, { timeout: 60_000 });

  await card.getByRole('button', { name: 'Deploy exact commit…' }).click();
  const dialog = page.getByRole('dialog', { name: `Deploy an exact commit of ${NAME}` });
  await dialog.getByText(first).click();
  await dialog.getByRole('button', { name: 'Deploy this commit' }).click();

  await expect(card.getByTestId('lp-running')).toContainText(`running ${first} · 1 newer commit(s) not applied`, { timeout: 60_000 });
  expect(git(repo(), 'rev-parse', 'local')).toBe(second);
  expect(installed()).not.toContain('with my edit');
  await expectRunning(browser, STOCK);
});
