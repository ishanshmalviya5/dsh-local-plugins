// Clean up keeps the running and previous versions even at "keep 1", and keeps a
// trial-merge folder with conflict resolutions that no update is tracking any more.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openLocalPlugins } from './settings.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';
const fixtures = () => join(home, '..', 'fixtures'); // beside this file's own dsh home
const fixture = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../fixtures/make.mjs', import.meta.url)), ...args], {
  env: { ...process.env, LPM_FIXTURE_ROOT: fixtures() }, stdio: 'pipe',
});
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

test('Clean up keeps the running and previous versions and unresolved work', async ({ page }) => {
  expect(url && home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  await openLocalPlugins(page, url);

  const section = page.getByTestId('lp-section');
  const card = page.getByTestId(`lp-card-${NAME}`);
  const root = join(home, 'local-plugins');
  const repo = join(root, NAME);
  const commit = (branch, file, text) => {
    git(repo, 'checkout', '-q', branch);
    writeFileSync(join(repo, file), `${text}\n`);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', text);
    const sha = git(repo, 'rev-parse', 'HEAD').slice(0, 12);
    git(repo, 'checkout', '-q', 'local');
    return sha;
  };

  await section.getByRole('button', { name: '+ Add' }).click();
  await page.getByRole('button', { name: 'New from origin' }).click();
  await page.getByTestId('lp-add-input').fill(`file://${join(fixtures(), 'git', `${NAME}.git`)}`);
  await page.getByRole('button', { name: 'Add locally' }).click();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(card.getByTestId('lp-running')).toBeVisible({ timeout: 60_000 });

  const shas = [];
  for (const text of ['two', 'three']) {
    shas.push(commit('local', 'notes.txt', text));
    await card.getByRole('button', { name: 'Apply latest commit' }).click();
    await expect(card.getByTestId('lp-running')).toContainText(shas.at(-1).slice(0, 7), { timeout: 60_000 });
  }

  // A conflicted merge, resolved, with no pending update: what a rebuilt registry leaves.
  const work = join(root, '.work', NAME);
  commit('upstream', 'notes.txt', 'theirs');
  mkdirSync(join(root, '.work'), { recursive: true });
  git(repo, 'worktree', 'add', '-q', '-B', 'lpm-update', work, 'local');
  expect(() => git(work, 'merge', '--no-edit', 'upstream')).toThrow();
  writeFileSync(join(work, 'notes.txt'), 'resolved by hand\n');
  mkdirSync(join(root, '.work', 'stray'));

  await section.getByTestId('lp-disk-toggle').click();
  await section.getByTestId('lp-keep-input').fill('1');
  await section.getByTestId('lp-retention').getByRole('button', { name: 'Save' }).click();
  await expect(section.getByTestId('lp-retention')).toContainText('Saved');
  await section.getByRole('button', { name: 'Clean up old snapshots…' }).click();

  const dialog = page.getByRole('dialog', { name: 'Clean up old snapshots' });
  await expect(dialog).toContainText('folders with conflict resolutions');
  await expect(dialog.getByRole('listitem').filter({ hasText: 'leftover trial merge' })).toHaveText(/stray/);
  for (const sha of shas) await expect(dialog).not.toContainText(sha);
  await dialog.getByRole('button', { name: /^Remove \d/ }).click();

  const deployed = () => readdirSync(join(root, '.deployed')).filter((n) => n.startsWith(`${NAME}@`)).sort();
  await expect.poll(() => existsSync(join(root, '.work', 'stray'))).toBe(false);
  await expect.poll(deployed).toEqual(shas.map((s) => `${NAME}@${s}`).sort());
  expect(readFileSync(join(work, 'notes.txt'), 'utf8')).toBe('resolved by hand\n');
});
