// An agent session opened from a plugin card holds the plugin's prompt; sending
// it reaches the local fake model, where a test can read what the model received.
// It uses "Squash my changes"; work-on-it.spec.mjs covers "Work on it".
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { FAKE_REPLY, startFakeModel, userText } from './fake-model.mjs';
import { migrate, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';
const fixtures = () => join(home, '..', 'fixtures');

let model;
test.beforeAll(async () => {
  model = await startFakeModel({ port: Number(process.env.DSH_BROWSER_MODEL_PORT) });
});
test.afterAll(async () => {
  await model?.close();
});

test('the prompt of an agent session reaches the fake model', async ({ page }) => {
  test.setTimeout(180_000);
  expect(home && process.env.DSH_BROWSER_MODEL_PORT, 'run through test/browser/run.mjs').toBeTruthy();
  execFileSync(process.execPath, [fileURLToPath(new URL('../fixtures/make.mjs', import.meta.url)), 'init'], {
    env: { ...process.env, LPM_FIXTURE_ROOT: fixtures() }, stdio: 'pipe',
  });
  execFileSync(process.env.DSH_BROWSER_DSH_BIN, ['plugin', '--profile', 'lpm-test', 'add', `git+file://${join(fixtures(), 'git', `${NAME}.git`)}`], { env: process.env, stdio: 'pipe' });

  const settings = await openLocalPlugins(page);
  await migrate(page, settings, NAME);
  const card = page.getByTestId(`lp-card-${NAME}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  // Squash is offered once there is a committed change
  writeFileSync(join(home, 'local-plugins', NAME, 'notes.txt'), 'my line\n');
  await card.getByRole('button', { name: 'Commit', exact: true }).click();
  await page.getByRole('dialog').last().getByRole('button', { name: 'Commit', exact: true }).click();
  await expect(page.getByTestId('lp-op')).toContainText(`✔ commit ${NAME}`);
  await card.getByTestId(`lp-squash-${NAME}`).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  const composer = page.getByRole('textbox').filter({ hasText: `local dsh plugin \`${NAME}\`` });
  await expect(composer).toBeVisible({ timeout: 30_000 });
  expect(model.requests, 'opening the session sends nothing by itself').toEqual([]);
  await page.getByRole('button', { name: /^Send/ }).click();

  await expect(page.getByRole('paragraph').filter({ hasText: FAKE_REPLY })).toBeVisible({ timeout: 60_000 });
  // dsh also asks the model for a session title, without tools: the agent's request is the one with them
  const sent = model.requests.find((r) => r.tools?.length);
  const received = userText(sent);
  expect(received).toContain(`Squash every local change to the local dsh plugin \`${NAME}\` (`);
  expect(received).toContain(`Repo: ${join(home, 'local-plugins', NAME)}.`);
  expect(received).toContain('Do NOT discard changes you did not make');
  // Local Plugins' own update check asks npm shortly after the start
  expect(model.blocked.filter((to) => to !== 'registry.npmjs.org:443'), 'dsh tried to reach outside this machine').toEqual([]);
});
