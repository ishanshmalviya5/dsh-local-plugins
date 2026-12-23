// One click on Reapply opens an agent and sends it the prompt. One plugin that cannot be
// reapplied does not stop another, and nothing is applied for me.
import { test, expect } from '@playwright/test';
import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_REPLY, fakeModelEnv, startFakeModel, userText } from './fake-model.mjs';
import { recordOlderDsh, registry, startDsh } from './next-start.mjs';
import { applyChange } from './reapply.mjs';
import { fixture, openLocalPlugins, openSettings } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const NAME = 'lpm-fake-git';
const BROKEN = 'lpm-fake-build';
const port = Number(process.env.DSH_BROWSER_MODEL_PORT);
const children = [];
let model;
test.beforeAll(async () => { model = await startFakeModel({ port }); });
test.afterAll(async () => {
  await Promise.all(children.map((c) => stopGroup(c)));
  await model?.close();
});

test('Reapply sends the prompt with one click, per plugin', async ({ page }) => {
  test.setTimeout(300_000);
  fixture('init');
  let settings = await openLocalPlugins(page);
  await applyChange(page, settings, NAME);
  await applyChange(page, settings, BROKEN);
  recordOlderDsh();

  const url = await startDsh(children, fakeModelEnv(port));
  // the reset changes the profile, which reloads the page: open it once that is over
  await expect.poll(() => [NAME, BROKEN].map((name) => registry().plugins[name].reapply?.status), { timeout: 90_000 }).toEqual(['pending', 'pending']);
  await page.goto(url);
  settings = await openSettings(page); // the first-run notice was answered on the first dsh
  const broken = settings.getByTestId(`lp-card-${BROKEN}`);
  await expect(broken.getByTestId('lp-reapply')).toBeVisible({ timeout: 90_000 });
  const origin = join(process.env.DSH_BROWSER_HOME, '..', 'fixtures', 'git', `${BROKEN}.git`);
  renameSync(origin, `${origin}.away`);
  await broken.getByRole('button', { name: 'Reapply', exact: true }).click();
  await expect(broken.getByTestId('lp-reapply')).toContainText('Reapply could not run', { timeout: 60_000 });
  expect(model.requests, 'no agent for a plugin that cannot be prepared').toEqual([]);

  await settings.getByTestId(`lp-card-${NAME}`).getByRole('button', { name: 'Reapply', exact: true }).click();
  await expect(page.getByRole('paragraph').filter({ hasText: FAKE_REPLY })).toBeVisible({ timeout: 60_000 });
  const sent = model.requests.find((r) => r.tools?.length);
  expect(userText(sent)).toContain(`Reapply my changes to the local dsh plugin \`${NAME}\``);
  expect(registry().plugins[NAME].applied).toBe(false);

  const after = await openSettings(page);
  await expect(after.getByTestId(`lp-card-${NAME}`).getByTestId('lp-reapply')).toContainText('has finished', { timeout: 60_000 });
  await expect(after.getByTestId(`lp-card-${NAME}`).getByRole('button', { name: 'Apply', exact: true })).toBeEnabled();
});
