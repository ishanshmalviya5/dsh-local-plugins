// Fix with agent opens a session on the conflicted update's folder with an unsent prompt.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFromOrigin, expectDraft, fixture, git, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';

test('Fix with agent leaves an unsent prompt that names the conflicted files', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const settings = await openLocalPlugins(page);
  await addFromOrigin(page, settings, NAME);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  const repo = join(home, 'local-plugins', NAME);
  writeFileSync(join(repo, 'notes.txt'), 'mine\n');
  git(repo, 'commit', '-q', '-am', 'my notes');
  fixture('git-release', NAME, '1.1.0', 'theirs');

  await page.getByTestId('lp-section').getByRole('button', { name: 'Check now' }).click();
  await card.getByRole('button', { name: 'Update', exact: true }).click();
  const conflict = card.getByTestId('lp-conflict');
  await expect(conflict).toContainText('notes.txt', { timeout: 60_000 });
  await conflict.getByRole('button', { name: 'Fix with agent' }).click();
  const work = join(home, 'local-plugins', '.work', NAME);
  await expectDraft(page, `Resolve the merge conflicts in this update worktree of the local dsh plugin \`${NAME}\``, '- notes.txt');
  expect(git(work, 'diff', '--name-only', '--diff-filter=U')).toContain('notes.txt'); // still for the agent to resolve
});
