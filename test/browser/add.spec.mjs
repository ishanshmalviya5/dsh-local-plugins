// Add from an origin: the plugin gets a card and its own repo, and dsh is not changed.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalPlugins } from './settings.mjs';
import { addPlugin, createOrigin, git, repo, spec } from './features.mjs';

test('Add from a git origin creates a local repo and leaves dsh unchanged', async ({ page }) => {
  createOrigin();
  const settings = await openLocalPlugins(page);
  const card = await addPlugin(page, settings);

  await expect(card.getByText('Not applied', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Apply', exact: true })).toBeVisible();
  await expect(card.getByTestId('lp-running')).toHaveCount(0);
  expect(readFileSync(join(repo(), 'notes.txt'), 'utf8')).toBe('line from upstream 1.0.0\n');
  expect(git(repo(), 'branch', '--show-current')).toBe('local');
  expect(spec()).toBeUndefined();
});
