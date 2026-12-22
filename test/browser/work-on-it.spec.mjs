// Work on it opens a new session with an unsent prompt. The record it puts on the
// card, and what Deploy features does with it, is deploy-features.spec.mjs.
import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { addFromOrigin, expectDraft, fixture, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';

test('Work on it leaves an unsent prompt in a new session', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const settings = await openLocalPlugins(page);
  await addFromOrigin(page, settings, NAME);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  // The prompt is set before the session is recorded and opened. A slow record makes
  // the lost prompt happen every time instead of now and then (1 run in 10 without).
  await page.route('**/local-plugins-api/recordWorkSession', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    await route.continue();
  });
  await card.getByRole('button', { name: 'Work on it' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  test.fail(true, 'the prompt can be missing from the new session: https://github.com/ishanshmalviya5/dsh-local-plugins/issues/16');
  await expectDraft(page, `You are working on the local dsh plugin \`${NAME}\``, `Repo: ${join(home, 'local-plugins', NAME)}`, 'Task:');
});
