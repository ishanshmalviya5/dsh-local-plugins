// Shared steps for the one-basic-test-per-feature specs (add, apply, commit,
// rollback, unlink, delete), on the lpm-fake-git fixture plugin: it adds a
// Settings section whose text shows which code a running dsh has loaded.
import { expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dismissOnboarding } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;

export const NAME = 'lpm-fake-git';
export const STOCK = `${NAME} 1.0.0 is live`;
export const EDITED = `${NAME} 1.0.0 is live, with my edit`;

const fixtures = () => join(home, '..', 'fixtures'); // beside this file's own dsh home
const profile = () => join(home, 'profiles', 'lpm-test');
export const repo = () => join(home, 'local-plugins', NAME);
const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'pipe', env: { ...process.env, LPM_FIXTURE_ROOT: fixtures() } });
export const git = (cwd, ...args) => sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], cwd).trim();

// What dsh is set up to load: the profile's dependency spec, and the text of the installed code.
export const spec = () => JSON.parse(readFileSync(join(profile(), 'package.json'), 'utf8')).dependencies?.[NAME];
export const installed = () => readFileSync(join(profile(), 'node_modules', NAME, 'client', 'client.js'), 'utf8');

// The fixture's bare git origin (and its working copy), made for this file.
export function createOrigin() {
  expect(url && home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  sh(process.execPath, [fileURLToPath(new URL('../fixtures/make.mjs', import.meta.url)), 'init']);
}

// The origin, plus the plugin installed in this dsh from a tarball of it.
export function installInDsh() {
  createOrigin();
  const work = join(fixtures(), 'src', NAME);
  const file = join(work, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...pkg, repository: `git+file://${join(fixtures(), 'git', `${NAME}.git`)}` }));
  git(work, 'commit', '-qam', 'name the repository');
  git(work, 'tag', '-f', 'v1.0.0');
  git(work, 'push', '-qf', '--tags', 'origin', 'main');
  sh('npm', ['pack', '--pack-destination', fixtures()], work);
  sh(dshBin, ['plugin', '--profile', 'lpm-test', 'add', `file:${join(fixtures(), `${NAME}-1.0.0.tgz`)}`], fixtures());
}

export async function addFromOrigin(page) {
  await page.getByTestId('lp-section').getByRole('button', { name: '+ Add' }).click();
  await page.getByRole('button', { name: 'New from origin' }).click();
  await page.getByTestId('lp-add-input').fill(`file://${join(fixtures(), 'git', `${NAME}.git`)}`);
  await page.getByRole('button', { name: 'Add locally' }).click();
  const card = page.getByTestId(`lp-card-${NAME}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  return card;
}

// Commit a change to the plugin's screen text in the local repo; returns the commit.
export function commitEdit() {
  const file = join(repo(), 'client', 'client.js');
  expect(existsSync(file)).toBe(true);
  writeFileSync(file, readFileSync(file, 'utf8').replace(' is live', ' is live, with my edit'));
  git(repo(), 'commit', '-qam', 'my edit');
  return git(repo(), 'rev-parse', 'HEAD');
}

// What a user sees after restarting dsh: start a dsh web on this home, open the
// plugin's own Settings section and check its text.
export async function expectRunning(browser, text) {
  const port = Number(new URL(url).port) + 20;
  const child = spawn(dshBin, ['--profile', 'lpm-test', '--port', String(port), '--no-open'], { env: process.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const context = await browser.newContext();
  try {
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
    await expect.poll(() => out.includes('dsh web: http'), { timeout: 60_000 }).toBe(true);
    const page = await context.newPage();
    await page.goto(out.split('\n').find((l) => l.includes('dsh web: http')).split('dsh web: ')[1].trim());
    await dismissOnboarding(page);
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: /^Settings/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: `${NAME} v1.0.0`, exact: true }).click({ timeout: 30_000 });
    await expect(page.getByTestId(NAME)).toHaveText(text);
  } finally {
    await context.close();
    await stopGroup(child); // nothing may still write into the copy when it is removed
  }
}
