// Migrate then Apply, from the screen, on a git-origin plugin that was edited by
// hand where dsh installed it: what goes live is the edited code.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;
const NAME = 'lpm-browser-git';
const CODE = 'export function apply() {}\nexport const line = "one";\n';

// A bare git origin, and the plugin installed in this dsh from a tarball of it.
function installPlugin() {
  const base = join(home, '..', 'fixture');
  const work = join(base, 'src');
  const bare = join(base, 'origin.git');
  const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, DSH_HOME: home } });
  const git = (...args) => sh('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], work);
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: NAME, version: '1.0.0', type: 'module', main: 'index.js', repository: `git+file://${bare}` }));
  writeFileSync(join(work, 'index.js'), CODE);
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-qm', 'init');
  git('tag', 'v1.0.0');
  sh('git', ['clone', '-q', '--bare', work, bare], base);
  sh('npm', ['pack', '--pack-destination', base], work);
  sh(dshBin, ['plugin', '--profile', 'lpm-test', 'add', `file:${join(base, `${NAME}-1.0.0.tgz`)}`], base);
}

async function openLocalPlugins(page) {
  await page.goto(url);
  for (let i = 0; i < 8; i++) { // dismiss onboarding without entering any credentials
    const dialog = page.locator('[role=dialog]');
    if ((await dialog.count()) === 0) break;
    for (const name of [/^OK$/, /^Continue$/, /close/i]) {
      const button = dialog.last().getByRole('button', { name });
      if ((await button.count()) > 0) {
        await button.first().click();
        await page.waitForTimeout(500);
        break;
      }
    }
  }
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: /^Settings/ }).click();
  await page.getByRole('dialog').getByText('Local Plugins', { exact: true }).click();
}

test('Migrate and Apply keep the hand edits of a git-origin plugin', async ({ page }) => {
  expect(url && home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  installPlugin();
  writeFileSync(join(home, 'profiles', 'lpm-test', 'node_modules', NAME, 'index.js'), CODE.replace('"one"', '"mine"'));

  await openLocalPlugins(page);
  await page.getByRole('button', { name: '+ Add' }).click();
  await page.getByTestId(`lp-pick-${NAME}`).click();
  await page.getByRole('button', { name: 'Migrate to local' }).click();

  await page.getByRole('button', { name: 'Apply', exact: true }).click({ timeout: 60_000 });
  const live = join(home, 'local-plugins', '.deployed', NAME, 'index.js');
  await expect.poll(() => (existsSync(live) ? readFileSync(live, 'utf8') : ''), { timeout: 60_000 }).toContain('"mine"');
  await expect(page.getByRole('button', { name: 'Apply latest commit' })).toBeVisible({ timeout: 60_000 });
});
