// Changes plugin state in this file's own dsh copy (the runner gives every spec
// file a fresh copy with its own DSH_HOME and port). 02-clean-state checks that
// the change did not reach any other copy.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;

test('adds a plugin to this copy of dsh', async () => {
  expect(home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  execFileSync(dshBin, ['plugin', '--profile', 'lpm-test', 'add', 'dsh-jev-decide'], {
    env: { ...process.env, DSH_HOME: home },
    stdio: 'pipe',
  });
  const pkg = JSON.parse(readFileSync(join(home, 'profiles', 'lpm-test', 'package.json'), 'utf8'));
  expect(Object.keys(pkg.dependencies ?? {})).toContain('dsh-jev-decide');
});
