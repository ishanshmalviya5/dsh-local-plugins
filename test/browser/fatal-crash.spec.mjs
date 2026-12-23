// A freshly applied plugin whose uncaught exception takes dsh down: dsh disposes its
// plugins before it exits, and that must not pass for a clean shutdown.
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

// Throws once the manager has recorded this start, as a bug in the plugin would.
const THROWER = `
import('node:fs').then(({ readFileSync }) => {
  const timer = setInterval(() => {
    let p;
    try { p = JSON.parse(readFileSync(process.env.DSH_HOME + '/local-plugins/registry.json', 'utf8')).plugins[${JSON.stringify(PLUGIN)}]; } catch { return; }
    if (!p?.probation?.procs?.length) return;
    clearInterval(timer);
    throw new Error('the applied change is broken');
  }, 200);
  timer.unref();
});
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

test('a plugin whose uncaught exception takes dsh down is reverted', async ({ page }) => {
  expect(url && home && dshBin, 'run through test/browser/run.mjs').toBeTruthy();
  execFileSync(dshBin, ['plugin', '--profile', 'lpm-test', 'add', PLUGIN], { env: process.env, stdio: 'pipe' });
  await page.goto(url);

  await op(page, 'migrate', { name: PLUGIN });
  const repo = join(home, 'local-plugins', PLUGIN);
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const entry = pkg.exports?.['.']?.import ?? pkg.exports?.['.']?.default ?? (typeof pkg.exports?.['.'] === 'string' ? pkg.exports['.'] : pkg.main ?? 'index.js');
  appendFileSync(join(repo, entry), THROWER);
  await op(page, 'commit', { name: PLUGIN, message: 'a change that throws' });
  await op(page, 'apply', { name: PLUGIN, allowScripts: true });
  const bad = registry().deployedSha;

  // Two starts on the port the suite's dsh holds: this plugin never loads in them.
  for (let i = 0; i < 2; i++) {
    const busy = startDsh(Number(new URL(url).port));
    await expect.poll(() => busy.child.exitCode, { timeout: 60_000 }).toBe(1);
    expect(busy.out).toContain('EADDRINUSE');
    expect(registry().probation).toMatchObject({ sha: bad, procs: [] });
    expect(registry().lastCrash).toBeUndefined();
  }

  const port = Number(new URL(url).port) + 60;
  const first = startDsh(port);
  await expect.poll(() => first.child.exitCode, { timeout: 60_000 }).toBe(1);
  expect(first.out).toContain('fatal uncaught exception'); // dsh's own fail-loud handler ended it

  const second = startDsh(port + 1);
  await expect.poll(() => registry().lastCrash?.sha, { timeout: 30_000 }).toBe(bad);
  await expect.poll(() => second.out.includes('dsh web: http'), { timeout: 60_000 }).toBe(true);
  const next = second.out.split('\n').find((l) => l.includes('dsh web: http')).split('dsh web: ')[1].trim();
  await page.goto(next);
  const popup = page.getByRole('dialog', { name: `${PLUGIN} crashed dsh and was reverted` });
  await popup.getByRole('button', { name: 'OK' }).click(); // it sits above dsh's own onboarding
  await expect(popup).toHaveCount(0);

  await openLocalPlugins(page, next);
  await expect(page.getByTestId(`lp-card-${PLUGIN}`).getByTestId('lp-running')).toContainText(`running ${registry().deployedSha.slice(0, 7)}`);
});
