// A git address with a password (a fake one, on a port nothing listens on): the
// failed Add is reported without it, and offers no Retry that would resend a mask.
import { test, expect } from '@playwright/test';
import { openLocalPlugins } from './settings.mjs';

const SECRET = 'not-a-real-password-123';

test('Add with a password in the address never shows it', async ({ page }) => {
  const settings = await openLocalPlugins(page);
  await settings.getByRole('button', { name: '+ Add' }).click();
  await page.getByRole('button', { name: 'New from origin' }).click();
  await page.getByTestId('lp-add-input').fill(`http://fake-user:${SECRET}@127.0.0.1:9/private-plugin.git`);
  await page.getByRole('button', { name: 'Add locally' }).click();

  await expect(settings.getByText('***@127.0.0.1:9').first()).toBeVisible({ timeout: 60_000 });
  await expect(settings.getByRole('button', { name: 'View logs' }).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
  await expect(settings.getByRole('button', { name: 'Retry' })).toHaveCount(0);
});
