// Unlink of a plugin whose update stopped on conflicts: dsh gets the original
// back and the half-done conflict resolution stays to be finished.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate, openLocalPlugins } from './settings.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;
const NAME = 'lpm-fake-git';
const fixtures = () => join(home, '..', 'fixtures'); // beside this file's own dsh home
const fixture = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../fixtures/make.mjs', import.meta.url)), ...args], {
  env: { ...process.env, LPM_FIXTURE_ROOT: fixtures() }, stdio: 'pipe',
});
const spec = () => JSON.parse(readFileSync(join(home, 'profiles', 'lpm-test', 'package.json'), 'utf8')).dependencies?.[NAME];

test('a plugin with a conflicted update can be unlinked, keeping the resolution work', async ({ page }) => {
  test.setTimeout(180_000); // migrate, apply, update, unlink and finish against a real dsh
  expect(url && home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  // installed the ordinary way first, so there is an original to go back to
  execFileSync(dshBin, ['plugin', '--profile', 'lpm-test', 'add', `git+file://${join(fixtures(), 'git', `${NAME}.git`)}`], { env: process.env, stdio: 'pipe' });
  const original = spec();

  const settings = await openLocalPlugins(page, url);
  await migrate(page, settings, NAME);
  const card = page.getByTestId(`lp-card-${NAME}`);
  const panel = page.getByTestId('lp-op');
  const dialog = () => page.getByRole('dialog').last();
  await expect(card).toBeVisible({ timeout: 60_000 });

  writeFileSync(join(home, 'local-plugins', NAME, 'notes.txt'), 'my line\n');
  await card.getByRole('button', { name: 'Commit', exact: true }).click();
  await dialog().getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(panel).toContainText(`✔ commit ${NAME}`);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(panel).toContainText(`✔ apply ${NAME}`, { timeout: 60_000 });

  fixture('git-release', NAME, '1.1.0', 'their line');
  await page.getByRole('button', { name: 'Check now' }).click();
  await card.getByRole('button', { name: 'Update', exact: true }).click({ timeout: 30_000 });
  const conflict = card.getByTestId('lp-conflict');
  await expect(conflict).toContainText('notes.txt');
  const resolution = join(home, 'local-plugins', '.work', NAME, 'notes.txt');
  writeFileSync(resolution, 'my line and their line\n');
  execFileSync('git', ['add', 'notes.txt'], { cwd: join(home, 'local-plugins', '.work', NAME), stdio: 'pipe' });

  await card.getByRole('button', { name: 'Unlink (restore original)' }).click();
  await expect(dialog()).toContainText('unfinished update');
  await dialog().getByRole('button', { name: /^(Confirm|Unlink|Continue|OK)/ }).click();
  await expect(card.getByRole('button', { name: 'Unlink (restore original)' })).toHaveCount(0, { timeout: 90_000 });

  expect(spec(), 'dsh is back on what it had').toBe(original);
  await expect(conflict).toContainText('dsh runs the original');
  expect(readFileSync(resolution, 'utf8')).toBe('my line and their line\n');

  await conflict.getByRole('button', { name: 'Finish update' }).click();
  await expect(conflict).toHaveCount(0, { timeout: 60_000 });
  expect(readFileSync(join(home, 'local-plugins', NAME, 'notes.txt'), 'utf8')).toBe('my line and their line\n');
});
