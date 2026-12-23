// Local Plugins lists itself on a fresh install, with no changes and no Unlink.
import { test, expect } from '@playwright/test';
import { openLocalPlugins } from './settings.mjs';

test('Local Plugins is listed by default without Unlink', async ({ page }) => {
  const settings = await openLocalPlugins(page);
  const card = settings.getByTestId('lp-card-dsh-local-plugins');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText('0 file(s) changed vs original');
  await expect(card.getByRole('button', { name: 'Work on it' })).toBeVisible();
  await expect(card.getByRole('button', { name: /Unlink/ })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Apply', exact: true })).toHaveCount(0);
});
