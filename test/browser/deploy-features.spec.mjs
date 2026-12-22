// Work committed during a Work on it session is offered by Deploy features after
// Apply, which opens a session with an unsent prompt and deploys nothing. Whether
// the Work on it prompt itself appears is work-on-it.spec.mjs's subject.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalPlugins, openSettings } from './settings.mjs';
import { addFixture, expectDraft, git, NAME } from './drafts.mjs';

const home = process.env.DSH_BROWSER_HOME;

test('Deploy features offers applied session work and leaves an unsent prompt', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  await openLocalPlugins(page);
  const card = await addFixture(page);
  const repo = join(home, 'local-plugins', NAME);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(card.getByTestId('lp-running')).toBeVisible({ timeout: 60_000 });

  await card.getByRole('button', { name: 'Work on it' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 }); // Settings closes once the session is recorded
  await openSettings(page);
  await expect(card.getByTestId('lp-work-session')).toContainText('A Work on it capture is pending', { timeout: 30_000 }); // the screen polls every 15 s

  // what the agent would have done, committed by hand
  writeFileSync(join(repo, 'notes.txt'), 'a new feature\n');
  git(repo, 'commit', '-q', '-am', 'Add a notes feature');
  await card.getByRole('button', { name: 'Apply latest commit' }).click({ timeout: 30_000 });
  await expect(card.getByTestId('lp-work-session')).toHaveCount(0, { timeout: 60_000 });

  await card.getByRole('button', { name: 'Deploy features…' }).click();
  const features = page.getByRole('dialog', { name: `Deploy features of ${NAME}` });
  await expect(features.getByTestId('lp-feature-no-deploy')).toContainText('This does not deploy anything');
  await features.getByRole('checkbox', { name: /^Select feature Add a notes feature/ }).check();
  const head = git(repo, 'rev-parse', 'local');
  await features.getByRole('button', { name: 'Open selected features in Creator mode' }).click();
  await expectDraft(page, `Reconstruct the selected features of the local dsh plugin \`${NAME}\``, 'Add a notes feature');
  expect(git(repo, 'rev-parse', 'local')).toBe(head);
  expect(git(repo, 'branch', '--show-current')).toBe('local');
});
