// Delete of a plugin that is not applied: the card goes and the repo moves to the trash.
import { test, expect } from '@playwright/test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalPlugins } from './settings.mjs';
import { NAME, addPlugin, commitEdit, createOrigin, git, repo, spec } from './features.mjs';

const trash = () => join(repo(), '..', '.trash');

test('Delete removes the card and moves the repo, with its commits, to the trash', async ({ page }) => {
  createOrigin();
  const settings = await openLocalPlugins(page);
  const card = await addPlugin(page, settings);
  const sha = commitEdit();

  await card.getByTestId(`lp-delete-${NAME}`).click();
  const dialog = page.getByRole('dialog', { name: `Delete local plugin ${NAME}?` });
  const confirm = dialog.getByRole('button', { name: 'Delete', exact: true });
  await expect(confirm).toBeDisabled();
  await page.getByTestId('lp-delete-input').fill(NAME);
  await confirm.click();

  await expect(card).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId('lp-section')).toContainText(`${NAME} was removed from the list`);
  expect(existsSync(repo())).toBe(false);
  const [moved] = readdirSync(trash());
  expect(git(join(trash(), moved), 'rev-parse', 'local')).toBe(sha);
  expect(spec()).toBeUndefined();
});
