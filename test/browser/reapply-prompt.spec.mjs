// After a dsh upgrade the Reapply prompt names my commits (hand edits too), the old and
// new dsh and the latest release, and nothing of mine is applied.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { op, recordOlderDsh, registry, startDsh } from './next-start.mjs';
import { applyChange, draft, repo } from './reapply.mjs';
import { fixture, openLocalPlugins } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const NAME = 'lpm-fake-git';
const children = [];
test.afterAll(() => Promise.all(children.map((c) => stopGroup(c))));

test('the Reapply prompt is built from my commits and the latest release', async ({ page }) => {
  test.setTimeout(240_000);
  fixture('init');
  await applyChange(page, await openLocalPlugins(page), NAME);
  writeFileSync(join(repo(NAME), 'byhand.txt'), 'edited by hand\n');
  recordOlderDsh();
  fixture('git-release', NAME, '1.1.0', 'their new line');

  const settings = await openLocalPlugins(page, await startDsh(children));
  const card = settings.getByTestId(`lp-card-${NAME}`);
  await expect(card.getByTestId('lp-reapply')).toContainText('Your changes are not running', { timeout: 90_000 });
  await expect(card.getByRole('button', { name: 'Reapply', exact: true })).toBeEnabled();

  await op(page, 'prepareReapply', { name: NAME });
  const { text } = await draft(page, NAME);
  expect(text).toMatch(/dsh changed 0\.0\.0-older → \S+/);
  expect(text).toContain('latest release is v1.1.0');
  expect(text).toMatch(/[0-9a-f]{12} local edits /);
  expect(text).toMatch(/[0-9a-f]{12} uncommitted edits, saved for Reapply/);
  expect(registry().plugins[NAME].applied).toBe(false);
});
