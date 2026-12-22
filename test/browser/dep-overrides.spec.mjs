// Dependency overrides from their dialog: Apply override installs and verifies
// it, Save override only commits, and Remove takes it out again.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFromOrigin, fixture, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';
const DEP = 'ms'; // small, no dependencies, no install scripts

test('a dependency override is applied and verified, saved without applying, and removed', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const settings = await openLocalPlugins(page);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  const panel = page.getByTestId('lp-op');
  const running = card.getByTestId('lp-running');
  const dialog = page.getByRole('dialog', { name: `Dependency overrides — ${NAME}` });
  const open = () => card.getByRole('button', { name: 'Dependency overrides' }).click();
  const fill = async (range) => {
    await dialog.getByPlaceholder(/^dependency/).fill(DEP);
    await dialog.getByPlaceholder('range').fill(range);
  };
  const repo = join(home, 'local-plugins', NAME);
  const committed = () => JSON.parse(execFileSync('git', ['show', 'local:package.json'], { cwd: repo, encoding: 'utf8' })).dependencies?.[DEP];
  const live = join(home, 'local-plugins', '.deployed', NAME);
  const liveJson = (...path) => JSON.parse(readFileSync(join(live, ...path, 'package.json'), 'utf8'));

  await addFromOrigin(page, settings, NAME);
  await open();
  await fill('2.1.3');
  await dialog.getByRole('button', { name: 'Apply override' }).click();
  await expect(panel).toContainText('✔ apply override', { timeout: 90_000 });
  expect(committed()).toBe('2.1.3');
  expect(liveJson().dependencies[DEP]).toBe('2.1.3');
  expect(liveJson('node_modules', DEP).version).toBe('2.1.3');
  await open();
  await expect(dialog).toContainText(`${DEP} → 2.1.3`);
  await expect(dialog).toContainText('Verified: latest overrides applied');

  await fill('2.1.2');
  await dialog.getByRole('button', { name: 'Save override' }).click();
  await expect(running).toContainText('not applied', { timeout: 60_000 });
  expect(committed()).toBe('2.1.2');
  expect(liveJson('node_modules', DEP).version, 'saving does not change what dsh runs').toBe('2.1.3');

  await open();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect.poll(committed, { timeout: 60_000 }).toBeUndefined();
  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await expect(running).not.toContainText('not applied', { timeout: 60_000 });
  expect(liveJson().dependencies?.[DEP]).toBeUndefined();
  expect(existsSync(join(live, 'node_modules', DEP))).toBe(false);
  await open();
  await expect(dialog).not.toContainText(`${DEP} →`);
});
