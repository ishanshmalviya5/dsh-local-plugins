// The reset run from a terminal: the next dsh shows my plugin back to stock, repo kept.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { applyMine, startDsh } from './next-start.mjs';
import { openLocalPlugins } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const home = process.env.DSH_BROWSER_HOME;
const PLUGIN = 'dsh-jev-decide';
const children = [];
test.afterAll(() => Promise.all(children.map((c) => stopGroup(c))));

test('undo.mjs --reset returns my plugin to stock', async ({ page }) => {
  execFileSync(process.env.DSH_BROWSER_DSH_BIN, ['plugin', '--profile', 'lpm-test', 'add', PLUGIN], { env: process.env, stdio: 'pipe' });
  await page.goto(process.env.DSH_BROWSER_URL);
  await applyMine(page, PLUGIN);

  const out = execFileSync(process.execPath, [join(home, 'local-plugins', '.undo', 'scripts', 'undo.mjs'), '--reset', '--home', home, '--profile', 'lpm-test',
    '--dsh-root', join(process.env.DSH_BROWSER_DSH_BIN, '..', '..', '@deepseek-ai', 'dsh')], { env: process.env, encoding: 'utf8' });
  expect(out).toContain(`reset ${PLUGIN}`);
  expect(out).toContain('done. Start dsh again');
  expect(out).not.toContain('cannot load');

  const settings = await openLocalPlugins(page, await startDsh(children));
  const card = settings.getByTestId(`lp-card-${PLUGIN}`);
  await expect(card.getByText('Not applied', { exact: true })).toBeVisible();
});
