// Update from the screen: the newer release is combined with my own commit, and
// what dsh runs stays as it was until I press Apply.
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFromOrigin, commit, fixture, openLocalPlugins } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';

test('Update merges the newer release with my commit and leaves the running version alone until Apply', async ({ page }) => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const settings = await openLocalPlugins(page);
  const card = settings.getByTestId(`lp-card-${NAME}`);
  const panel = page.getByTestId('lp-op');
  const running = card.getByTestId('lp-running');
  const update = card.getByRole('button', { name: 'Update', exact: true });
  const live = join(home, 'local-plugins', '.deployed', NAME);
  const liveFile = (file) => readFileSync(join(live, file), 'utf8');

  await addFromOrigin(page, settings, NAME);
  writeFileSync(join(home, 'local-plugins', NAME, 'mine.txt'), 'my file\n');
  await commit(page, card, NAME);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(panel).toContainText(`✔ apply ${NAME}`, { timeout: 60_000 });
  const before = (await running.innerText()).match(/running (\w+)/)[1];

  fixture('git-release', NAME, '1.1.0', 'line from upstream 1.1.0');
  await settings.getByRole('button', { name: 'Check now' }).click();
  await expect(card.getByText(/^Update available/)).toBeVisible();
  await update.click();
  await expect(panel).toContainText(`✔ update ${NAME}`, { timeout: 60_000 });
  await expect(update).toHaveCount(0);
  await expect(running).toContainText(`running ${before}`);
  await expect(running).toContainText('not applied');
  expect(liveFile('notes.txt')).toBe('line from upstream 1.0.0\n');

  await card.getByRole('button', { name: 'Apply latest commit' }).click();
  await expect(running).not.toContainText(before, { timeout: 60_000 });
  await expect(running).not.toContainText('not applied');
  expect(liveFile('notes.txt')).toBe('line from upstream 1.1.0\n');
  expect(JSON.parse(liveFile('package.json')).version).toBe('1.1.0');
  expect(existsSync(join(live, 'mine.txt')), 'my commit is still in what dsh runs').toBe(true);
});
