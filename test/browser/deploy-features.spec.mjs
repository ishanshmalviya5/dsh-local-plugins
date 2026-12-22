// After a Deploy features session my repo is on its normal branch, so Commit,
// Apply and Update still work from the screen. The local fake model receives the
// session's prompt; the test then plays the agent and runs its git commands.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_REPLY, startFakeModel, userText } from './fake-model.mjs';
import { addFromOrigin, commit, fixture, openLocalPlugins, openSettings } from './settings.mjs';
import { followFeatureDraft } from '../fixtures/follow-draft.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';

let model;
test.beforeAll(async () => {
  model = await startFakeModel({ port: Number(process.env.DSH_BROWSER_MODEL_PORT) });
});
test.afterAll(async () => {
  await model?.close();
});

test('Commit, Apply and Update work after a Deploy features session', async ({ page }) => {
  test.setTimeout(300_000);
  expect(home && process.env.DSH_BROWSER_MODEL_PORT, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const repo = join(home, 'local-plugins', NAME);
  const liveFile = (file) => readFileSync(join(home, 'local-plugins', '.deployed', NAME, file), 'utf8');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  const panel = page.getByTestId('lp-op');

  let settings = await openLocalPlugins(page);
  let card = settings.getByTestId(`lp-card-${NAME}`);
  await addFromOrigin(page, settings, NAME);

  // a captured feature: a Work on it session, then a commit that is applied
  await card.getByRole('button', { name: 'Work on it' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  // the prompt may or may not be filled in (#16): replace it either way
  await page.getByRole('textbox').last().fill('Add my feature.');
  await page.getByRole('button', { name: /^Send/ }).click();
  await expect(page.getByRole('paragraph').filter({ hasText: FAKE_REPLY })).toBeVisible({ timeout: 60_000 });
  settings = await openSettings(page);
  card = settings.getByTestId(`lp-card-${NAME}`);
  writeFileSync(join(repo, 'feature.txt'), 'my feature\n');
  await commit(page, card, NAME);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(panel).toContainText(`✔ apply ${NAME}`, { timeout: 60_000 });

  // the Deploy features session
  await card.getByRole('button', { name: 'Deploy features…' }).click();
  const picker = page.getByRole('dialog', { name: `Deploy features of ${NAME}` });
  await picker.getByRole('checkbox').check();
  await picker.getByRole('button', { name: 'Open selected features in Creator mode' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByRole('textbox').filter({ hasText: 'Reconstruct the selected features' })).toBeVisible({ timeout: 30_000 });
  const asked = model.requests.length;
  await page.getByRole('button', { name: /^Send/ }).click();
  const prompt = () => model.requests.slice(asked).filter((r) => r.tools?.length).map(userText).find((t) => t.includes('Reconstruct the selected features'));
  await expect.poll(() => Boolean(prompt()), { timeout: 60_000 }).toBe(true);
  followFeatureDraft(prompt(), repo);
  expect(git('branch', '--show-current')).toBe('local');

  settings = await openSettings(page);
  card = settings.getByTestId(`lp-card-${NAME}`);
  writeFileSync(join(repo, 'later.txt'), 'later\n');
  await commit(page, card, NAME);
  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await expect(card.getByTestId('lp-running')).not.toContainText('not applied', { timeout: 60_000 });
  expect(liveFile('later.txt')).toBe('later\n');

  expect(model.blocked, 'dsh tried to reach outside this machine').toEqual([]);
  fixture('git-release', NAME, '1.1.0', 'line from upstream 1.1.0');
  await settings.getByRole('button', { name: 'Check now' }).click();
  await card.getByRole('button', { name: 'Update', exact: true }).click();
  await expect(panel).toContainText(`✔ update ${NAME}`, { timeout: 60_000 });
  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await expect(card.getByTestId('lp-running')).not.toContainText('not applied', { timeout: 60_000 });
  expect(liveFile('notes.txt')).toBe('line from upstream 1.1.0\n');
  expect(liveFile('later.txt')).toBe('later\n');
  // "Check now" also asks npm about npm-origin plugins; the proxy refuses it
  expect(model.blocked.filter((to) => to !== 'registry.npmjs.org:443'), 'dsh tried to reach outside this machine').toEqual([]);
});
