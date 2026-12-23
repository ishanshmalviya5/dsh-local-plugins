// Recent operations lists what ran, marks a failure with its code, and shows a log.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFromOrigin, fixture, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';

test('Recent operations lists successes and failures, each with its log', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const settings = await openLocalPlugins(page);
  const section = page.getByTestId('lp-section');
  const history = section.getByTestId('lp-history');
  await section.getByTestId('lp-history-toggle').click();
  await expect(history).toContainText('startup recovery'); // the one operation every start runs

  await addFromOrigin(page, settings, NAME);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  await expect(history.getByText(/^✔ add /)).toBeVisible();

  // an Apply that is refused
  writeFileSync(join(home, 'local-plugins', NAME, 'notes.txt'), 'uncommitted\n');
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  const failed = history.getByText(`✖ apply ${NAME}`);
  await expect(failed).toBeVisible({ timeout: 60_000 });
  await expect(history).toContainText('UNCOMMITTED_EDITS');

  await failed.click();
  await expect(section.locator('pre').filter({ hasText: 'ERROR:' }).last()).toContainText('uncommitted');
  await section.getByTestId('lp-history-toggle').click();
  await expect(history).toHaveCount(0);
});
