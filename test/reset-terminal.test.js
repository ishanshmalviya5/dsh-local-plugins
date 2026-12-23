// The same reset from a terminal, for a dsh that will not start (#30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { g, makeWorld, writePkg } from './helpers.js';
import { createManager } from '../lib/actions.js';

const SELF = 'dsh-local-plugins';
const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

/** dsh has Local Plugins installed and one applied plugin, and is now stopped. */
async function stopped(t, installSelf) {
  const w = makeWorld();
  t.after(w.cleanup);
  const pj = join(w.profileDir, 'package.json');
  const profile = JSON.parse(w.read(pj));
  writePkg(w.profileDir, { 'package.json': { ...profile, dependencies: { ...profile.dependencies, [SELF]: '^0.3.1' } } });
  const installed = join(w.profileDir, 'node_modules', SELF);
  writePkg(installed, { 'package.json': { name: SELF, version: '0.3.1' } });
  installSelf?.(installed);
  const mgr = createManager(w.env, { selfDir: PACKAGE });
  await mgr.startup(w.log);
  await mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  writeFileSync(join(w.env.repoDir('lpm-npm'), 'mine.js'), 'export const mine = 1;\n');
  await mgr.commit({ name: 'lpm-npm' }, w.log);
  await mgr.apply({ name: 'lpm-npm' }, w.log);
  const head = g(w.env.repoDir('lpm-npm'), 'rev-parse', 'local');
  const run = () => execFileSync(process.execPath, [join(w.env.root, '.undo', 'scripts', 'undo.mjs'), '--reset', '--home', w.dshHome, '--dsh-root', w.dshRoot], { encoding: 'utf8' });
  const deps = () => JSON.parse(w.read(pj)).dependencies;
  return { ...w, run, deps, head };
}

test('the terminal reset puts plugins back to stock, keeps the repos and says how to go on', async (t) => {
  const w = await stopped(t, (dir) => {
    for (const rel of ['package.json', 'lib', 'client/client.js']) cpSync(join(PACKAGE, rel), join(dir, rel), { recursive: true });
  });
  const out = w.run();
  assert.doesNotMatch(w.deps()['lpm-npm'], /^link:/);
  assert.equal(w.deps()[SELF], '^0.3.1', 'a stock Local Plugins that loads stays');
  assert.equal(g(w.env.repoDir('lpm-npm'), 'rev-parse', 'local'), w.head);
  assert.match(out, /reset lpm-npm/);
  assert.match(out, /Start dsh again \(dsh --profile web\)/);
  assert.ok(out.includes(w.env.root), 'where the repos are');
});

test('dsh goes on without a Local Plugins that cannot load, and the retry is printed', async (t) => {
  const w = await stopped(t); // only a package.json: it cannot load
  const out = w.run();
  assert.equal(w.deps()[SELF], undefined);
  assert.ok(existsSync(w.env.repoDir(SELF)) && existsSync(w.env.repoDir('lpm-npm')));
  assert.match(out, /dsh plugin --profile web add dsh-local-plugins/);
});
