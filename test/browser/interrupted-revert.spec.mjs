// A freshly applied plugin that kills dsh again while it is being reverted: the revert
// still completes, and the next dsh stays up and says what happened.
import { test, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openLocalPlugins } from './settings.mjs';
import { stopGroup } from './stop.mjs';

const url = process.env.DSH_BROWSER_URL;
const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;
const PLUGIN = 'dsh-jev-decide';
const children = [];

// Dies as soon as anything else may run after the manager recorded this start (or a revert).
const KILLER = `
import('node:fs').then(({ readFileSync }) => setInterval(() => {
  let p;
  try { p = JSON.parse(readFileSync(process.env.DSH_HOME + '/local-plugins/registry.json', 'utf8')).plugins[${JSON.stringify(PLUGIN)}]; } catch { return; }
  if (p?.probation?.procs?.length || p?.revert) process.exit(1);
}, 5).unref());
`;

test.afterAll(() => Promise.all(children.map((c) => stopGroup(c)))); // an exiting dsh still writes the registry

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

const registry = () => JSON.parse(readFileSync(join(home, 'local-plugins', 'registry.json'), 'utf8')).plugins[PLUGIN];

function startDsh(port) {
  const child = spawn(dshBin, ['--profile', 'lpm-test', '--port', String(port), '--no-open'], { env: process.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  const dsh = { child, out: '' };
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { dsh.out += d; });
  return dsh;
}

const died = (dsh) => expect.poll(() => dsh.child.exitCode, { timeout: 60_000 }).toBe(1);

test('a plugin that kills dsh again during its revert is still reverted', async ({ page }) => {
  expect(url && home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  execFileSync(dshBin, ['plugin', '--profile', 'lpm-test', 'add', PLUGIN], { env: process.env, stdio: 'pipe' });
  await page.goto(url);

  await op(page, 'migrate', { name: PLUGIN });
  const repo = join(home, 'local-plugins', PLUGIN);
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const entry = pkg.exports?.['.']?.import ?? pkg.exports?.['.']?.default ?? (typeof pkg.exports?.['.'] === 'string' ? pkg.exports['.'] : pkg.main ?? 'index.js');
  appendFileSync(join(repo, entry), KILLER);
  await op(page, 'commit', { name: PLUGIN, message: 'a change that kills dsh' });
  await op(page, 'apply', { name: PLUGIN, allowScripts: true });
  const bad = registry().deployedSha;

  const port = Number(new URL(url).port) + 40;
  await died(startDsh(port));       // the first dsh to load the change
  await died(startDsh(port + 1));   // dies again while reverting it
  const third = startDsh(port + 2); // no longer loads it, and finishes the revert
  await expect.poll(() => third.out.includes('dsh web: http'), { timeout: 60_000 }).toBe(true);
  await expect.poll(() => registry().lastCrash?.sha, { timeout: 60_000 }).toBe(bad);
  expect(registry().revert).toBeUndefined();

  const next = third.out.split('\n').find((l) => l.includes('dsh web: http')).split('dsh web: ')[1].trim();
  await page.goto(next);
  const popup = page.getByRole('dialog', { name: `${PLUGIN} crashed dsh and was reverted` });
  // enabled only when this dsh has the session services the client uses
  await expect(popup.getByRole('button', { name: 'Work on it' })).toBeEnabled();
  await popup.getByRole('button', { name: 'OK' }).click(); // it sits above dsh's own onboarding
  await expect(popup).toHaveCount(0);

  await openLocalPlugins(page, next);
  await expect(page.getByTestId(`lp-card-${PLUGIN}`).getByTestId('lp-running')).toContainText(`running ${registry().deployedSha.slice(0, 7)}`);
  expect(third.child.exitCode).toBe(null);
});
