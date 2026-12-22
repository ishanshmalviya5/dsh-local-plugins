// A second dsh on the same home, started right after the first one that loads a
// freshly applied plugin, must not revert it.
import { test, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectFailureOn02, openLocalPlugins } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;
const PLUGIN = 'dsh-jev-decide';
const children = [];

// Wait for them to exit: the runner removes this dsh's folder after the file.
test.afterAll(() => Promise.all(children.map((c) => stopGroup(c))));

const api = (page, action, body = {}) => page.evaluate(async ([a, b]) => {
  const res = await fetch(`/local-plugins-api/${a}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const data = await res.json();
  if (!data.ok) throw new Error(`${a}: ${data.error?.message}`);
  return data.value;
}, [action, body]);

async function op(page, action, body) {
  const { opId } = await api(page, action, body);
  let done;
  await expect.poll(async () => (done = await api(page, 'op', { id: opId })).status, { timeout: 60_000 }).not.toBe('running');
  expect(done.status, `${action}: ${JSON.stringify(done.error ?? null)}`).not.toBe('error');
}

const recoveries = () => {
  const file = join(home, 'local-plugins', 'logs', 'operations.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.includes('startup recovery')).length : 0;
};

// Another `dsh web` on the same home; resolves once its startup recovery has finished.
async function startDsh(port) {
  const before = recoveries();
  const child = spawn(dshBin, ['--profile', 'lpm-test', '--port', String(port), '--no-open'], { env: process.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
  await expect.poll(() => out.includes('dsh web: http'), { timeout: 60_000 }).toBe(true);
  await expect.poll(recoveries, { timeout: 30_000 }).toBeGreaterThan(before);
  return out.split('\n').find((l) => l.includes('dsh web: http')).split('dsh web: ')[1].trim();
}

test('a second dsh on the same home leaves a freshly applied plugin running', async ({ page }) => {
  expect(url && home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  execFileSync(dshBin, ['plugin', '--profile', 'lpm-test', 'add', PLUGIN], { env: process.env, stdio: 'pipe' });
  await page.goto(url);
  expectFailureOn02();

  await op(page, 'migrate', { name: PLUGIN });
  writeFileSync(join(home, 'local-plugins', PLUGIN, 'LOCAL-EDIT.md'), 'my change\n');
  await op(page, 'commit', { name: PLUGIN, message: 'add LOCAL-EDIT.md' });
  await op(page, 'apply', { name: PLUGIN, allowScripts: true });
  const applied = (await api(page, 'state')).plugins.find((p) => p.name === PLUGIN).deployedSha;

  const port = Number(new URL(url).port) + 20;
  await startDsh(port);                        // the first dsh to load the change
  const second = await startDsh(port + 1);     // and another one beside it

  await openLocalPlugins(page, second);

  await expect(page.getByTestId(`lp-card-${PLUGIN}`).getByTestId('lp-running')).toContainText(`running ${applied.slice(0, 7)}`);
  await expect(page.getByText(/crashed dsh/)).toHaveCount(0);
});
