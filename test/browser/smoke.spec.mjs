// Smoke test: the latest dsh web opens, its dialogs can be dismissed, and the
// Local Plugins page is reachable from the Settings dialog.
import { test, expect } from '@playwright/test';

const url = process.env.DSH_BROWSER_URL;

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

test('dsh web opens and shows the Local Plugins page', async ({ page }) => {
  expect(url, 'DSH_BROWSER_URL must be set by test/browser/run.mjs').toBeTruthy();
  await page.goto(url);
  await clearDialogs(page);

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: /^Settings/ }).click();
  await page.getByRole('dialog').getByText('Local Plugins', { exact: true }).click();

  await expect(page.getByRole('dialog').getByText('Local Plugins', { exact: true })).toBeVisible();
});
