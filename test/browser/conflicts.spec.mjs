// An Update that conflicts with my commit on an applied plugin: the card says so,
// the running version is untouched, and it goes live only after I resolve it,
// finish and Apply.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFromOrigin, commit, fixture, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';

test('a conflicted Update is resolved, finished and applied, with the running version untouched until then', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const settings = await openLocalPlugins(page);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  const panel = page.getByTestId('lp-op');
  const conflict = card.getByTestId('lp-conflict');
  const finish = () => conflict.getByRole('button', { name: 'Finish update' }).click();
  const work = join(home, 'local-plugins', '.work', NAME);
  const liveNotes = () => readFileSync(join(home, 'local-plugins', '.deployed', NAME, 'notes.txt'), 'utf8');

  await addFromOrigin(page, settings, NAME);
  writeFileSync(join(home, 'local-plugins', NAME, 'notes.txt'), 'my line\n');
  await commit(page, card, NAME);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(panel).toContainText(`✔ apply ${NAME}`, { timeout: 60_000 });

  fixture('git-release', NAME, '1.1.0', 'their line');
  await settings.getByRole('button', { name: 'Check now' }).click();
  await card.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(conflict).toContainText('Your live plugin is unchanged.', { timeout: 60_000 });
  await expect(conflict).toContainText('• notes.txt');
  await expect(card.getByText('Conflict', { exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
  expect(liveNotes()).toBe('my line\n');

  // the markers are still there
  await finish();
  await expect(panel).toContainText('conflict markers remain in: notes.txt');
  // edited, but not marked resolved
  writeFileSync(join(work, 'notes.txt'), 'my line and their line\n');
  await finish();
  await expect(panel).toContainText('not marked resolved: notes.txt');
  await expect(conflict).toBeVisible();

  execFileSync('git', ['add', 'notes.txt'], { cwd: work, stdio: 'pipe' });
  await finish();
  await expect(panel).toContainText(`✔ finish update ${NAME}`, { timeout: 60_000 });
  await expect(conflict).toHaveCount(0);
  expect(liveNotes()).toBe('my line\n');

  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await expect.poll(liveNotes, { timeout: 60_000 }).toBe('my line and their line\n');
});
