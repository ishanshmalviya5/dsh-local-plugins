// Smoke test: dsh web opens, its first-run dialogs can be dismissed, and the
// Local Plugins page is reachable from the Settings dialog.
import { test, expect } from '@playwright/test';
import { openLocalPlugins } from './settings.mjs';

test('dsh web opens and shows the Local Plugins page', async ({ page }) => {
  const settings = await openLocalPlugins(page);
  await expect(settings.getByTestId('lp-section').getByText('Local Plugins', { exact: true })).toBeVisible();
});
