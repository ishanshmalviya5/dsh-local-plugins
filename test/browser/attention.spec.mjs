// The Attention card: it lists what needs me, stays dismissed until a problem is new,
// offers a restart when one is needed, and never a way into Settings.
import { test, expect } from '@playwright/test';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFromOrigin, commit, dismissOnboarding, fixture, openLocalPlugins, openSettings } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';
const root = () => join(home, 'local-plugins');

const reload = async (page) => {
  await page.reload();
  await dismissOnboarding(page);
};
const closeSettings = async (page) => {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

test('the Attention card shows each problem and returns after Dismiss only for a new one', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const settings = await openLocalPlugins(page);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  const attention = page.getByTestId('lp-attention');
  await expect(attention).toHaveCount(0);

  // a restart is needed
  await addFromOrigin(page, settings, NAME);
  writeFileSync(join(root(), NAME, 'notes.txt'), 'my line\n');
  await commit(page, card, NAME);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByTestId('lp-op')).toContainText(`✔ apply ${NAME}`, { timeout: 60_000 });
  await closeSettings(page);
  await expect(attention).toContainText('Restart dsh web to load your changes.');
  await expect(attention.getByRole('button')).toHaveText(['Restart dsh web', 'Dismiss']);

  // the button asks for the restart; answered here, so this run's dsh stays up
  let asked = 0;
  await page.route('**/local-plugins-api/restart', (route) => { asked++; return route.fulfill({ json: { ok: true, value: { restarting: true } } }); });
  await attention.getByRole('button', { name: 'Restart dsh web' }).click();
  await expect.poll(() => asked).toBe(1);
  await page.unroute('**/local-plugins-api/restart');

  // dismissed, also after a reload
  await reload(page);
  await attention.getByRole('button', { name: 'Dismiss' }).click();
  await expect(attention).toHaveCount(0);
  await reload(page);
  const again = await openSettings(page);
  await expect(again.getByTestId('lp-restart')).toBeVisible(); // the state has loaded
  await expect(attention).toHaveCount(0);

  // a conflict is new
  fixture('git-release', NAME, '1.1.0', 'their line');
  await again.getByRole('button', { name: 'Check now' }).click();
  await again.getByTestId(`lp-card-${NAME}`).getByRole('button', { name: 'Update', exact: true }).click();
  await expect(again.getByTestId('lp-conflict')).toBeVisible({ timeout: 60_000 });
  await closeSettings(page);
  await expect(attention).toContainText(`${NAME}: an update is stopped on merge conflicts.`);
  await expect(attention).toContainText('Restart dsh web to load your changes.');
  await attention.getByRole('button', { name: 'Dismiss' }).click();
  await expect(attention).toHaveCount(0);

  // broken: the repo lost its history
  const registry = join(root(), 'registry.json');
  const edit = (change) => {
    const reg = JSON.parse(readFileSync(registry, 'utf8'));
    change(reg.plugins[NAME]);
    writeFileSync(registry, JSON.stringify(reg));
  };
  edit((p) => { p.pending = null; });
  renameSync(join(root(), NAME, '.git'), join(root(), `${NAME}.git-away`));
  await reload(page);
  await expect(attention).toContainText(`${NAME} is broken`);
  await attention.getByRole('button', { name: 'Dismiss' }).click();
  await expect(attention).toHaveCount(0);

  // disabled, as a crash revert leaves it
  renameSync(join(root(), `${NAME}.git-away`), join(root(), NAME, '.git'));
  edit((p) => { p.disabled = true; p.lastCrash = { at: 1 }; });
  await reload(page);
  await expect(attention).toContainText(`${NAME} is disabled`);
  await expect(attention.getByRole('button', { name: /settings/i })).toHaveCount(0);
});
