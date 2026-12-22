// Shared steps for the specs that open an agent session or use the git fixture plugin.
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const home = process.env.DSH_BROWSER_HOME;
export const NAME = 'lpm-fake-git';
export const fixtures = () => join(home, '..', 'fixtures'); // beside this file's own dsh home
export const fixture = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../fixtures/make.mjs', import.meta.url)), ...args], {
  env: { ...process.env, LPM_FIXTURE_ROOT: fixtures() }, stdio: 'pipe',
});
export const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

/** Add the fixture plugin from its origin; returns its card. */
export async function addFixture(page) {
  fixture('init');
  const section = page.getByTestId('lp-section');
  await section.getByRole('button', { name: '+ Add' }).click();
  await page.getByRole('button', { name: 'New from origin' }).click();
  await page.getByTestId('lp-add-input').fill(`file://${join(fixtures(), 'git', `${NAME}.git`)}`);
  await page.getByRole('button', { name: 'Add locally' }).click();
  const card = page.getByTestId(`lp-card-${NAME}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  return card;
}

/**
 * The new session shows `text` in its message box, unsent. Nothing here ever sends
 * it: the dsh under test has no model to answer.
 */
export async function expectDraft(page, ...texts) {
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  const box = page.getByRole('textbox').filter({ hasText: texts[0] });
  await expect(box).toBeVisible({ timeout: 30_000 });
  for (const text of texts) await expect(box).toContainText(text);
}
