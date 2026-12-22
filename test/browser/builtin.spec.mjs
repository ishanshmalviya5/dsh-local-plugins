// A built-in plugin from start to end: it is replaced inside dsh only after I
// confirm, with my committed edit, and Unlink puts the original back.
import { test, expect } from '@playwright/test';
import { appendFileSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commit, migrate, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = '@deepseek-ai/dsh-time-context';
const MINE = '// lpm-browser: my edit of a built-in plugin';

test('a built-in plugin runs my commit after I confirm, and Unlink restores the original', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  const settings = await openLocalPlugins(page);
  await migrate(page, settings, NAME);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  await expect(card.getByText('core', { exact: true })).toBeVisible({ timeout: 60_000 });

  const { core } = JSON.parse(readFileSync(join(home, 'local-plugins', 'registry.json'), 'utf8')).plugins[NAME];
  const repo = join(home, 'local-plugins', NAME.replace('/', '__'));
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const root = pkg.exports?.['.'] ?? pkg.main;
  const entry = typeof root === 'string' ? root : root.import ?? root.default;
  const installed = () => readFileSync(join(core.path, entry), 'utf8');
  const original = installed();
  appendFileSync(join(repo, entry), `\n${MINE}\n`);
  await commit(page, card, NAME);

  const apply = card.getByRole('button', { name: 'Apply', exact: true });
  const confirm = page.getByRole('dialog', { name: `Replace the built-in ${NAME}?` });
  await apply.click();
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(apply).toBeVisible();
  expect(lstatSync(core.path).isSymbolicLink()).toBe(false);
  expect(installed()).toBe(original);

  await apply.click();
  await confirm.getByRole('button', { name: 'Continue' }).click();
  await expect(card.getByText('Applied', { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(settings.getByTestId('lp-restart')).toBeVisible();
  expect(lstatSync(core.path).isSymbolicLink()).toBe(true);
  expect(installed()).toContain(MINE);

  await card.getByRole('button', { name: 'Unlink (restore original)' }).click();
  await page.getByRole('dialog', { name: `Unlink ${NAME} and restore the original?` }).getByRole('button', { name: 'Continue' }).click();
  await expect(apply).toBeVisible({ timeout: 90_000 });
  expect(lstatSync(core.path).isSymbolicLink()).toBe(false);
  expect(installed()).toBe(original);
});
