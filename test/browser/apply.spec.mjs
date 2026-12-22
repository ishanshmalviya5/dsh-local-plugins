// Apply: the card shows the Running version, and a restarted dsh runs that commit.
import { test, expect } from '@playwright/test';
import { openLocalPlugins } from './settings.mjs';
import { NAME, EDITED, addPlugin, commitEdit, createOrigin, expectRunning, installed, spec } from './features.mjs';

test('Apply makes dsh run the committed code', async ({ page, browser }) => {
  createOrigin();
  const settings = await openLocalPlugins(page);
  const card = await addPlugin(page, settings);
  const sha = commitEdit();

  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByTestId('lp-op')).toContainText(`✔ apply ${NAME}`, { timeout: 60_000 });
  await expect(card.getByText('Applied', { exact: true })).toBeVisible();
  await expect(card.getByTestId('lp-running')).toContainText(`running ${sha.slice(0, 12)}`);
  expect(spec()).toContain('link:');
  expect(installed()).toContain('with my edit');
  await expectRunning(browser, EDITED);
});
