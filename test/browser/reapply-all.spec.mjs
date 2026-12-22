// Reapply all restores the Running version, reads as a failure while a plugin
// stays off, and leaves a built-in plugin stock when the dsh version changed.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { cpSync, lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { migrate, openLocalPlugins } from './settings.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;
const PLUGIN = 'dsh-jev-decide';
const BUILTIN = '@deepseek-ai/dsh-time-context';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const registryFile = () => join(home, 'local-plugins', 'registry.json');
const spec = () => json(join(home, 'profiles', 'lpm-test', 'package.json')).dependencies?.[PLUGIN];
const dsh = (...args) => execFileSync(dshBin, ['plugin', '--profile', 'lpm-test', ...args], { env: { ...process.env, DSH_HOME: home }, stdio: 'pipe' });
const edit = (change) => {
  const registry = json(registryFile());
  change(registry);
  writeFileSync(registryFile(), JSON.stringify(registry));
};
/** What a start after a reinstall records. */
const raiseBanner = (registry, lost) => { registry.upgrade = { from: registry.dshVersion, to: registry.dshVersion, lost }; };

/** Built-in plugins ask before Apply. */
async function apply(page, card, { confirm: asks = false } = {}) {
  await card.getByRole('button', { name: 'Apply', exact: true }).click({ timeout: 60_000 });
  const confirm = page.getByRole('dialog').last().getByRole('button', { name: /^(Confirm|Apply|Continue|OK)/ });
  const applied = card.getByRole('button', { name: 'Unlink (restore original)' });
  if (asks) await confirm.click();
  await expect(applied).toBeVisible({ timeout: 90_000 });
}

test('Reapply all restores the Running version, or says why it did not', async ({ page }) => {
  expect(url && home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  dsh('add', PLUGIN);
  const original = spec();
  const settings = await openLocalPlugins(page, url);
  await migrate(page, settings, PLUGIN);
  const card = settings.getByTestId(`lp-card-${PLUGIN}`);
  await apply(page, card);
  const banner = settings.getByTestId('lp-upgrade');
  const reapply = banner.getByRole('button', { name: 'Reapply all' });

  // a reinstall, and a Running version that cannot be restored
  dsh('add', `${PLUGIN}@${original}`);
  let running;
  edit((registry) => {
    running = registry.plugins[PLUGIN].deployedSha;
    registry.plugins[PLUGIN].deployedSha = '0'.repeat(40);
    raiseBanner(registry, 1);
  });
  await reapply.click({ timeout: 30_000 }); // the screen polls every 15 s
  await expect(settings.getByText('Reapply all failed').first()).toBeVisible({ timeout: 90_000 });
  await expect(settings.getByText(`${PLUGIN}: ERROR`).first()).toBeVisible();
  await expect(banner).toBeVisible();
  await expect(card.getByText('Reapply required', { exact: true })).toBeVisible();
  expect(spec()).toBe(original);

  edit((registry) => { registry.plugins[PLUGIN].deployedSha = running; });
  await reapply.click();
  await expect(banner).toHaveCount(0, { timeout: 90_000 });
  await expect(card.getByText('Applied', { exact: true })).toBeVisible();
  expect(spec()).toContain('link:');

  // a dsh version change: the built-in stays stock
  await migrate(page, settings, BUILTIN);
  await apply(page, settings.getByTestId(`lp-card-${BUILTIN}`), { confirm: true });
  let core;
  edit((registry) => {
    ({ core } = registry.plugins[BUILTIN]);
    registry.plugins[BUILTIN].core.dshVersion = '0.0.0-older';
    raiseBanner(registry, 1);
  });
  rmSync(core.path);
  cpSync(core.backup, core.path, { recursive: true });
  await reapply.click({ timeout: 30_000 });
  await expect(settings.getByText(`${BUILTIN}: left stock because dsh changed 0.0.0-older`)).toBeVisible({ timeout: 90_000 });
  await expect(banner).toHaveCount(0);
  expect(lstatSync(core.path).isSymbolicLink()).toBe(false);
});
