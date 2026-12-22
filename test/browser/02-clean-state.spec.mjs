// Observes plugin state in its own fresh dsh copy: the plugin added by
// 01-changes-plugin-state must not be here.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.DSH_BROWSER_HOME;

test('starts from a clean plugin state', async () => {
  expect(home, 'run through test/browser/run.mjs').toBeTruthy();
  const pkg = JSON.parse(readFileSync(join(home, 'profiles', 'lpm-test', 'package.json'), 'utf8'));
  expect(Object.keys(pkg.dependencies ?? {})).not.toContain('dsh-jev-decide');
});
