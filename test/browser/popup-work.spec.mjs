// "Work on it" on the crash pop-up opens a session with an unsent prompt, and the
// pop-up does not come back. The crash itself is covered by fatal-crash.spec.mjs.
import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFromOrigin, fixture, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';

test('Work on it on the crash pop-up leaves an unsent prompt', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const settings = await openLocalPlugins(page);
  await addFromOrigin(page, settings, NAME);
  const title = `${NAME} crashed dsh and was reverted`;

  // what a start after a crash records
  const file = join(home, 'local-plugins', 'registry.json');
  const registry = JSON.parse(readFileSync(file, 'utf8'));
  registry.notices = [{ id: 'crash-1', at: Date.now(), dismissed: false, kind: 'crash-revert', plugin: NAME, title, message: 'It was reverted.' }];
  writeFileSync(file, JSON.stringify(registry));

  const popup = page.getByRole('dialog', { name: title });
  await expect(popup).toContainText('It was reverted.', { timeout: 30_000 }); // the screen polls every 15 s
  const work = popup.getByRole('button', { name: 'Work on it' });

  // a session that cannot be prepared says why, and the pop-up stays to try again
  await page.route('**/local-plugins-api/agentDraft', (route) => route.fulfill({ json: { ok: false, error: { message: 'the draft could not be read' } } }));
  await work.click();
  await expect(popup.getByRole('alert')).toContainText('Could not open an agent session: the draft could not be read');
  await page.unroute('**/local-plugins-api/agentDraft');

  await work.click();
  await expect(popup).toHaveCount(0);
  await expect(page.getByRole('textbox').filter({ hasText: 'crashed dsh after it was applied' })).toContainText(`\`${NAME}\``, { timeout: 30_000 });
  expect(JSON.parse(readFileSync(file, 'utf8')).notices[0].dismissed).toBe(true);
});
