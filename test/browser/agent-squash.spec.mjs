// Squash my changes opens a session with an unsent prompt and rewrites nothing itself.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalPlugins } from './settings.mjs';
import { addFixture, expectDraft, git, NAME } from './drafts.mjs';

const home = process.env.DSH_BROWSER_HOME;

test('Squash my changes leaves an unsent prompt and keeps the history', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  await openLocalPlugins(page);
  const card = await addFixture(page);
  const squash = card.getByTestId(`lp-squash-${NAME}`);
  await expect(squash).toHaveCount(0); // nothing to squash yet

  const repo = join(home, 'local-plugins', NAME);
  writeFileSync(join(repo, 'notes.txt'), 'mine\n');
  git(repo, 'commit', '-q', '-am', 'my change');
  const head = git(repo, 'rev-parse', 'local');

  await squash.click({ timeout: 30_000 }); // the screen polls every 15 s
  await expectDraft(page, `Squash every local change to the local dsh plugin \`${NAME}\``, `Repo: ${repo}`, 'git branch lpm-backup/pre-squash-');
  expect(git(repo, 'rev-parse', 'local')).toBe(head);
});
