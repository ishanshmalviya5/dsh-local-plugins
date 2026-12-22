// Steps shared by the browser specs: open Settings -> Local Plugins, add a
// plugin, commit, and drive the fixture plugins.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.DSH_BROWSER_URL;
const version = process.env.DSH_BROWSER_DSH_VERSION;

// A dsh with no credentials shows the Preview Notice until it is acknowledged
// (once per copy), then "Get started" (every page load). Both open only after the
// page has synced its settings, so wait for them by name: an empty page right
// after goto does not mean there is no dialog. No credentials are entered.
// A spec file with the fake model has a (fake) key, so its dsh shows the notice
// only: such a file can call openLocalPlugins once.
export async function dismissOnboarding(page) {
  const notice = page.getByRole('dialog', { name: 'Preview Notice' });
  const getStarted = page.getByRole('dialog', { name: 'Get started' });
  if (process.env.DSH_BROWSER_MODEL_PORT) {
    await notice.getByRole('button', { name: 'Continue' }).click({ timeout: 30_000 });
  } else {
    await expect(notice.or(getStarted)).toBeVisible({ timeout: 30_000 });
    if (await notice.isVisible()) await notice.getByRole('button', { name: 'Continue' }).click();
    await getStarted.getByRole('button', { name: 'Close' }).click();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

// The plugin does not load on dsh 0.2. Call this right before the first step that
// needs it, so that a broken harness still fails the run. Every caller reports an
// error once the plugin loads on 0.2: then delete this function.
export function expectFailureOn02() {
  expect(version, 'run through test/browser/run.mjs').toBeTruthy();
  test.fail(version.startsWith('0.2.'), 'the plugin does not load on dsh 0.2: https://github.com/ishanshmalviya5/dsh-local-plugins/issues/15');
}

// Open dsh web and go to Settings -> Local Plugins. Returns the Settings dialog
// once the page has loaded its data. `target` is another dsh web than this file's.
export async function openLocalPlugins(page, target = url) {
  expect(target, 'run through test/browser/run.mjs').toBeTruthy();
  await page.goto(target);
  await dismissOnboarding(page);
  return openSettings(page);
}

// The same, from a dsh web page that is already open with no dialog on it.
export async function openSettings(page) {
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: /^Settings/ }).click();
  await expect(page.getByRole('dialog')).toBeVisible();

  expectFailureOn02();
  await page.getByRole('dialog').getByRole('button', { name: 'Local Plugins', exact: true }).click();
  const section = page.getByTestId('lp-section');
  await expect(section.or(page.getByText(/^Could not load:/))).toBeVisible({ timeout: 30_000 });
  await expect(section).toBeVisible();
  return page.getByRole('dialog').filter({ has: section });
}

export async function migrate(page, settings, name) {
  await settings.getByRole('button', { name: '+ Add' }).click();
  const add = page.getByRole('dialog').last();
  await add.getByTestId(`lp-pick-${name}`).click();
  await add.getByRole('button', { name: 'Migrate to local' }).click();
}

// The fixture plugins of test/fixtures/make.mjs, kept beside this file's own dsh home.
const fixtures = () => join(process.env.DSH_BROWSER_HOME, '..', 'fixtures');

export const fixture = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../fixtures/make.mjs', import.meta.url)), ...args], {
  env: { ...process.env, LPM_FIXTURE_ROOT: fixtures() }, stdio: 'pipe',
});

// "+ Add" → "New from origin" with one of the git fixtures.
export async function addFromOrigin(page, settings, name) {
  await settings.getByRole('button', { name: '+ Add' }).click();
  await page.getByRole('button', { name: 'New from origin' }).click();
  await page.getByTestId('lp-add-input').fill(`file://${join(fixtures(), 'git', `${name}.git`)}`);
  await page.getByRole('button', { name: 'Add locally' }).click();
  await expect(settings.getByTestId(`lp-card-${name}`)).toBeVisible({ timeout: 30_000 });
}

// The card's Commit button and its dialog.
export async function commit(page, card, name) {
  await card.getByRole('button', { name: 'Commit', exact: true }).click();
  await page.getByRole('dialog', { name: `Commit ${name}` }).getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(page.getByTestId('lp-op')).toContainText(`✔ commit ${name}`);
}

export const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

// The new agent session shows `texts` in its message box, unsent.
export async function expectDraft(page, ...texts) {
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  const box = page.getByRole('textbox').filter({ hasText: texts[0] });
  await expect(box).toBeVisible({ timeout: 30_000 });
  for (const text of texts) await expect(box).toContainText(text);
}
