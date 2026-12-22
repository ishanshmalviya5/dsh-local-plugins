// Disk usage measures each plugin, and measures again after a deployment.
import { test, expect } from '@playwright/test';
import { openLocalPlugins } from './settings.mjs';
import { addFixture, NAME } from './drafts.mjs';

test('Disk usage shows each plugin and follows a new deployment', async ({ page }) => {
  await openLocalPlugins(page);
  const section = page.getByTestId('lp-section');
  const card = await addFixture(page);
  await section.getByTestId('lp-disk-toggle').click();
  const disk = section.getByTestId('lp-disk');
  const row = disk.getByText(NAME, { exact: true }).locator('..');
  await expect(row).toContainText(/repo [1-9][\d.]* (KB|MB) · 0 snapshot\(s\)/, { timeout: 30_000 });
  await expect(disk).toContainText(/Total [1-9][\d.]* (KB|MB)/);

  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(card.getByTestId('lp-running')).toBeVisible({ timeout: 60_000 });
  await disk.getByRole('button', { name: 'Measure again' }).click();
  await expect(row).toContainText('1 snapshot(s)', { timeout: 30_000 });
});
