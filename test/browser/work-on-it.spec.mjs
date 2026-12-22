// "Work on it" opens a new session whose composer holds the plugin's prompt,
// from the plugin card and from the crash pop-up.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { startFakeModel } from './fake-model.mjs';
import { fixture, migrate, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';

// dsh needs a model key to show a composer that can be sent from; the fake model
// also refuses anything dsh tries to reach outside this machine.
let model;
test.beforeAll(async () => {
  model = await startFakeModel({ port: Number(process.env.DSH_BROWSER_MODEL_PORT) });
});
test.afterAll(async () => {
  await model?.close();
});

test('Work on it always fills the new session\'s prompt', async ({ page }) => {
  test.setTimeout(180_000);
  expect(home && process.env.DSH_BROWSER_MODEL_PORT, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  execFileSync(process.env.DSH_BROWSER_DSH_BIN, ['plugin', '--profile', 'lpm-test', 'add', `git+file://${join(home, '..', 'fixtures', 'git', `${NAME}.git`)}`], { env: process.env, stdio: 'pipe' });
  const composer = (text) => page.getByRole('textbox').filter({ hasText: text });

  const settings = await openLocalPlugins(page);
  await migrate(page, settings, NAME);
  const card = page.getByTestId(`lp-card-${NAME}`);
  await expect(card).toBeVisible({ timeout: 60_000 });

  await card.getByRole('button', { name: 'Work on it', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  await expect(composer(`local dsh plugin \`${NAME}\``)).toBeVisible({ timeout: 30_000 });

  // The crash pop-up, as a revert leaves it (fatal-crash.spec.mjs makes a real one).
  const registry = join(home, 'local-plugins', 'registry.json');
  const reg = JSON.parse(readFileSync(registry, 'utf8'));
  const title = `${NAME} crashed dsh and was reverted`;
  reg.notices = [{ id: 'n1', at: Date.now(), dismissed: false, kind: 'crash-revert', plugin: NAME, title, message: 'It was reverted.' }];
  writeFileSync(registry, JSON.stringify(reg));
  await page.reload();
  const popup = page.getByRole('dialog', { name: title });
  const work = popup.getByRole('button', { name: 'Work on it', exact: true });

  // a prompt that cannot be prepared says why, and the pop-up stays to try again
  await page.route('**/local-plugins-api/agentDraft', (route) => route.fulfill({ json: { ok: false, error: { message: 'the draft could not be read' } } }));
  await work.click({ timeout: 30_000 });
  await expect(popup.getByRole('alert')).toContainText('Could not open an agent session: the draft could not be read');
  await page.unroute('**/local-plugins-api/agentDraft');

  await work.click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  await expect(composer(`\`${NAME}\``).filter({ hasText: 'crashed dsh after it was applied' })).toBeVisible({ timeout: 30_000 });

  expect(model.requests, 'opening a session sends nothing by itself').toEqual([]);
  expect(model.blocked, 'dsh tried to reach outside this machine').toEqual([]);
});
