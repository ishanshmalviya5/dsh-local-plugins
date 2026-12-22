// Finish update: a deleted file conflict (no markers) blocks it until the file is
// marked resolved, and a renamed package is still caught after a conflict.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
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
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });

test('Finish update waits for every conflicted file and applies the package checks', async ({ page }) => {
  expect(url && home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const upstream = join(fixtures(), 'src', NAME);
  const release = (tag) => {
    git(upstream, 'add', '-A');
    git(upstream, 'commit', '-q', '-m', tag);
    git(upstream, 'tag', tag);
    git(upstream, 'push', '-q', '--tags', 'origin', 'main');
  };
  writeFileSync(join(upstream, 'extra.txt'), 'from upstream\n');
  release('v1.0.1');

  await openLocalPlugins(page, url);
  const section = page.getByTestId('lp-section');
  const card = page.getByTestId(`lp-card-${NAME}`);
  const panel = page.getByTestId('lp-op');
  const conflict = card.getByTestId('lp-conflict');
  const repo = join(home, 'local-plugins', NAME);
  const work = join(home, 'local-plugins', '.work', NAME);
  const commit = (file) => {
    writeFileSync(join(repo, file), 'mine\n');
    git(repo, 'commit', '-q', '-am', `my ${file}`);
  };
  const update = async () => {
    await section.getByRole('button', { name: 'Check now' }).click();
    await card.getByRole('button', { name: 'Update', exact: true }).click();
    await expect(conflict).toBeVisible();
  };
  const finish = () => conflict.getByRole('button', { name: 'Finish update' }).click();

  await section.getByRole('button', { name: '+ Add' }).click();
  await page.getByRole('button', { name: 'New from origin' }).click();
  await page.getByTestId('lp-add-input').fill(`file://${join(fixtures(), 'git', `${NAME}.git`)}`);
  await page.getByRole('button', { name: 'Add locally' }).click();
  await expect(card).toBeVisible({ timeout: 30_000 });

  // upstream deletes a file I changed
  commit('extra.txt');
  git(upstream, 'rm', '-q', 'extra.txt');
  release('v1.1.0');
  await update();
  await expect(conflict).toContainText('extra.txt');
  await expect(conflict).toContainText('git rm <file>');
  await finish();
  await expect(panel).toContainText('Finish update failed');
  await expect(panel).toContainText('not marked resolved: extra.txt');
  await expect(conflict).toBeVisible();
  git(work, 'rm', '-q', 'extra.txt');
  await finish();
  await expect(panel).toContainText(`✔ finish update ${NAME}`);
  await expect(conflict).toBeHidden();

  // upstream renames the package in a release that also conflicts
  commit('notes.txt');
  writeFileSync(join(upstream, 'notes.txt'), 'theirs\n');
  const pkg = JSON.parse(readFileSync(join(upstream, 'package.json'), 'utf8'));
  writeFileSync(join(upstream, 'package.json'), `${JSON.stringify({ ...pkg, name: 'renamed-upstream' }, null, 2)}\n`);
  release('v1.2.0');
  await update();
  writeFileSync(join(work, 'notes.txt'), 'both\n');
  git(work, 'add', 'notes.txt');
  await finish();
  await expect(panel).toContainText('Finish update failed');
  await expect(panel).toContainText('renamed-upstream');
  await expect(panel).toContainText('Press Abort');
  await expect(conflict).toBeVisible();
  await conflict.getByRole('button', { name: 'Abort' }).click();
  await page.getByRole('dialog', { name: `Abort the update of ${NAME}?` }).getByRole('button', { name: 'Continue' }).click();
  await expect(conflict).toBeHidden();
});
