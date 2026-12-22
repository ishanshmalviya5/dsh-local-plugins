// Apply, Update and Dependency overrides refuse uncommitted edits, name the
// files and offer Commit (ADR 0001). Driven through the real Settings page.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';
const fixtures = () => join(home, '..', 'fixtures'); // beside this file's own dsh home
const fixture = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../fixtures/make.mjs', import.meta.url)), ...args], {
  env: { ...process.env, LPM_FIXTURE_ROOT: fixtures() }, stdio: 'pipe',
});

// Dismiss onboarding dialogs without entering any credentials.
async function clearDialogs(page) {
  for (let i = 0; i < 8; i++) {
    const dialog = page.locator('[role=dialog]');
    if ((await dialog.count()) === 0) return;
    const last = dialog.last();
    for (const name of [/^OK$/, /^Continue$/, /close/i]) {
      const button = last.getByRole('button', { name });
      if ((await button.count()) > 0) {
        await button.first().click();
        await page.waitForTimeout(500);
        break;
      }
    }
  }
}

test('uncommitted edits stop Apply, Update and Dependency overrides until they are committed', async ({ page }) => {
  expect(url && home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  await page.goto(url);
  // the preview notice can arrive after the page: wait for it, or it lands on top of Settings later
  await page.getByRole('dialog').first().waitFor({ timeout: 15_000 }).catch(() => {});
  await clearDialogs(page);
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: /^Settings/ }).click();
  await page.getByRole('dialog').getByText('Local Plugins', { exact: true }).click();

  const section = page.getByTestId('lp-section');
  const card = page.getByTestId(`lp-card-${NAME}`);
  const panel = page.getByTestId('lp-op');
  const dialog = (title) => page.getByRole('dialog', { name: title });
  const edit = (file) => writeFileSync(join(home, 'local-plugins', NAME, file), `${file}\n`);
  const refused = async (title, files) => {
    await expect(panel).toContainText(`${title} failed`);
    for (const file of files) await expect(panel).toContainText(file);
    await expect(panel).toContainText('Commit');
    await expect(page.getByTestId('lp-op-commit')).toBeVisible();
  };
  const commit = async () => {
    await page.getByTestId('lp-op-commit').click();
    await dialog(`Commit ${NAME}`).getByRole('button', { name: 'Commit', exact: true }).click();
    await expect(panel).toContainText(`✔ commit ${NAME}`);
  };

  await section.getByRole('button', { name: '+ Add' }).click();
  await page.getByRole('button', { name: 'New from origin' }).click();
  await page.getByTestId('lp-add-input').fill(`file://${join(fixtures(), 'git', `${NAME}.git`)}`);
  await page.getByRole('button', { name: 'Add locally' }).click();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(panel).toContainText(`✔ apply ${NAME}`);
  const running = await card.getByTestId('lp-running').innerText();

  // Apply
  edit('notes.txt');
  edit('scratch.txt');
  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await refused('Apply', ['notes.txt', 'scratch.txt']);
  await expect(card.getByTestId('lp-running')).toContainText(running.split(' · ')[0]);
  await commit();
  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await expect(panel).toContainText(`✔ apply ${NAME}`);
  await expect(card.getByTestId('lp-running')).not.toContainText(running.split(' · ')[0]);

  // Update
  fixture('git-release', NAME, '1.1.0', 'line from upstream 1.0.0');
  await section.getByRole('button', { name: 'Check now' }).click();
  await expect(card.getByRole('button', { name: 'Update', exact: true })).toBeVisible();
  edit('half-done.txt');
  await card.getByRole('button', { name: 'Update', exact: true }).click();
  await refused('Update', ['half-done.txt']);
  await expect(card.getByRole('button', { name: 'Update', exact: true })).toBeVisible();
  await commit();

  // Dependency overrides: both buttons
  edit('wip.txt');
  for (const button of ['Save override', 'Apply override']) {
    await card.getByRole('button', { name: 'Dependency overrides' }).click();
    const overrides = dialog(`Dependency overrides — ${NAME}`);
    await overrides.getByPlaceholder(/^dependency/).fill('left-pad');
    await overrides.getByRole('button', { name: button }).click();
    await refused(button === 'Save override' ? 'Dependency override' : 'Apply override', ['wip.txt']);
    await panel.getByRole('button', { name: 'dismiss' }).click();
  }
});
