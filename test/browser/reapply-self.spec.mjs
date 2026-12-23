// A changed Local Plugins is reapplied without a click after a dsh upgrade. With no model
// the Attention card says so, and Reapply tries again.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeModelEnv, startFakeModel, userText } from './fake-model.mjs';
import { op, recordOlderDsh, registry, startDsh } from './next-start.mjs';
import { repo } from './reapply.mjs';
import { commit, openLocalPlugins, openSettings } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const SELF = 'dsh-local-plugins';
const port = Number(process.env.DSH_BROWSER_MODEL_PORT);
const children = [];
let model;
test.beforeAll(async () => { model = await startFakeModel({ port }); });
test.afterAll(async () => {
  await Promise.all(children.map((c) => stopGroup(c)));
  await model?.close();
});

/** This package as the npm release a reset installs, without asking npm. */
function stockRelease() {
  const npm = join(process.env.DSH_BROWSER_HOME, '..', 'fixtures', 'npm');
  const dir = join(npm, SELF);
  mkdirSync(dir, { recursive: true });
  const packed = execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', dir], { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', stdio: 'pipe' }).trim();
  renameSync(join(dir, packed), join(dir, `${registry().plugins[SELF].upstreamVersion}.tgz`));
  return npm;
}

test('a changed Local Plugins starts its own Reapply, and can be retried when there is no model', async ({ page }) => {
  test.setTimeout(300_000);
  const settings = await openLocalPlugins(page);
  const card = settings.getByTestId(`lp-card-${SELF}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  writeFileSync(join(repo(SELF), 'mine.txt'), 'my change\n');
  await commit(page, card, SELF);
  await op(page, 'apply', { name: SELF });
  const LPM_NPM_FIXTURES = stockRelease();
  recordOlderDsh();

  model.down = true;
  const env = { ...fakeModelEnv(port), LPM_NPM_FIXTURES };
  await page.goto(await startDsh(children, env));
  await expect(page.getByTestId('lp-attention')).toContainText('Restart dsh web', { timeout: 120_000 });
  expect(model.requests, 'nothing is sent before the restart').toEqual([]);
  await Promise.all(children.splice(0).map((c) => stopGroup(c)));
  await page.goto(await startDsh(children, env));
  const attention = page.getByTestId('lp-attention');
  await expect(attention).toContainText(`${SELF}: Reapply could not run, so it stays stock.`, { timeout: 120_000 });
  expect(model.requests.map(userText).join()).toContain(`Reapply my changes to the local dsh plugin \`${SELF}\``);
  expect(registry().plugins[SELF].applied).toBe(false);

  model.down = false;
  const again = await openSettings(page);
  await again.getByTestId(`lp-card-${SELF}`).getByRole('button', { name: 'Reapply', exact: true }).click();
  await expect.poll(() => registry().plugins[SELF].reapply.status, { timeout: 90_000 }).toBe('done');
});
