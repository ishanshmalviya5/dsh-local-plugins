// Smoke test: dsh web opens, its first-run dialogs can be dismissed, and the
// Local Plugins page is reachable from the Settings dialog.
import { test, expect } from '@playwright/test';

const url = process.env.DSH_BROWSER_URL;
const version = process.env.DSH_BROWSER_DSH_VERSION;

// A dsh with no credentials shows the Preview Notice until it is acknowledged
// (once per copy), then "Get started" (every page load). Both open only after the
// page has synced its settings, so wait for them by name: an empty page right
// after goto does not mean there is no dialog. No credentials are entered.
async function dismissOnboarding(page) {
  const notice = page.getByRole('dialog', { name: 'Preview Notice' });
  const getStarted = page.getByRole('dialog', { name: 'Get started' });
  await expect(notice.or(getStarted)).toBeVisible({ timeout: 30_000 });
  if (await notice.isVisible()) await notice.getByRole('button', { name: 'Continue' }).click();
  await getStarted.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('dsh web opens and shows the Local Plugins page', async ({ page }) => {
  expect(url && version, 'run through test/browser/run.mjs').toBeTruthy();
  await page.goto(url);
  await dismissOnboarding(page);

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: /^Settings/ }).click();
  const settings = page.getByRole('dialog');
  await expect(settings).toBeVisible();

  // Expected failure from here on only, so a broken harness still fails the run.
  // It reports an error as soon as the page loads on 0.2: then delete this line.
  test.fail(version.startsWith('0.2.'), 'the plugin does not load on dsh 0.2: https://github.com/ishanshmalviya5/dsh-local-plugins/issues/15');

  await settings.getByRole('button', { name: 'Local Plugins', exact: true }).click();
  await expect(settings.getByTestId('lp-section').getByText('Local Plugins', { exact: true })).toBeVisible();
});
