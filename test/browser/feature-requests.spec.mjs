// A captured feature keeps what I asked for in its session, and nothing that dsh
// itself added to the conversation. The agent session talks to the local fake
// model; the test plays the agent and changes a file.
import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_REPLY, startFakeModel } from './fake-model.mjs';
import { addFromOrigin, commit, fixture, openLocalPlugins, openSettings } from './settings.mjs';

const home = process.env.DSH_BROWSER_HOME;
const NAME = 'lpm-fake-git';
const REQUESTS = ['Add a greeting command.', 'Make the greeting say hello twice.'];

let model;
test.beforeAll(async () => {
  model = await startFakeModel({ port: Number(process.env.DSH_BROWSER_MODEL_PORT) });
});
test.afterAll(async () => {
  await model?.close();
});

test('a captured feature holds the requests I made in its session', async ({ page }) => {
  test.setTimeout(300_000);
  expect(home && process.env.DSH_BROWSER_MODEL_PORT, 'run through test/browser/run.mjs').toBeTruthy();
  fixture('init');
  const repo = join(home, 'local-plugins', NAME);

  let settings = await openLocalPlugins(page);
  let card = settings.getByTestId(`lp-card-${NAME}`);
  await addFromOrigin(page, settings, NAME);

  await card.getByRole('button', { name: 'Work on it' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 60_000 });
  let replies = 0;
  for (const request of REQUESTS) {
    // the prompt may or may not be filled in (#16): replace it either way
    await page.getByRole('textbox').last().fill(request);
    await page.getByRole('button', { name: /^Send/ }).click();
    await expect(page.getByRole('paragraph').filter({ hasText: FAKE_REPLY })).toHaveCount(++replies, { timeout: 60_000 });
  }

  settings = await openSettings(page);
  card = settings.getByTestId(`lp-card-${NAME}`);
  writeFileSync(join(repo, 'greeting.txt'), 'hello hello\n');
  await commit(page, card, NAME);
  await card.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByTestId('lp-op')).toContainText(`✔ apply ${NAME}`, { timeout: 60_000 });

  await card.getByRole('button', { name: 'Deploy features…' }).click();
  const picker = page.getByRole('dialog', { name: `Deploy features of ${NAME}` });
  // the picker names the feature after my latest request
  await expect(picker.getByRole('checkbox', { name: `Select feature ${REQUESTS[1]} from` })).toBeVisible();
  // its saved summary, which a Deploy features session reads, has every request and nothing else
  const features = join(repo, '.git', 'lpm', 'features');
  const [id] = readdirSync(features);
  const summary = readFileSync(join(features, id, 'summary.md'), 'utf8');
  expect(summary.split('## User requests\n')[1].split('\n\n')[0]).toBe(REQUESTS.map((r) => `- ${r}`).join('\n'));
});
