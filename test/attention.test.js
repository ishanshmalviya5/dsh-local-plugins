// The Attention card's list of current problems, and its dismissal saved on the host.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, makeGitOrigin, g } from './helpers.js';
import { loadRegistry, saveRegistry } from '../lib/registry.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => w.cleanup());

const problems = async () => (await w.mgr.state(null)).problems;
const kinds = async () => (await problems()).map((p) => `${p.kind}:${p.plugin ?? ''}`);
const shown = async () => (await problems()).some((p) => !p.dismissed);
const dismiss = async () => w.mgr.dismissProblems({ ids: (await problems()).map((p) => p.id) });
const edit = (fn) => { const reg = loadRegistry(w.env.registryFile); fn(reg); saveRegistry(w.env.registryFile, reg); };

async function applied() {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
}
async function conflicted() {
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  const mine = w.env.repoDir('lpm-git');
  writeFileSync(join(mine, 'index.js'), 'export const line = "mine";\n');
  await w.mgr.commit({ name: 'lpm-git', message: 'mine' }, w.log);
  writeFileSync(join(origin.work, 'index.js'), 'export const line = "theirs";\n');
  g(origin.work, 'commit', '-qam', 'theirs');
  g(origin.work, 'push', '-q', 'origin', 'main');
  await w.mgr.checkUpdates({}, w.log);
  await w.mgr.update({ name: 'lpm-git' }, w.log);
}

test('a needed restart is a problem until dsh has restarted', async () => {
  assert.deepEqual(await problems(), []);
  await applied();
  assert.deepEqual(await kinds(), ['restart:']);
  w.mgr.boot();
  assert.deepEqual(await problems(), []);
});

test('a dismissed problem stays dismissed, and a new one brings the card back', async () => {
  await applied();
  await dismiss();
  assert.equal(await shown(), false);
  assert.equal(await shown(), false, 'the dismissal is saved');
  await conflicted();
  assert.deepEqual(await kinds(), ['restart:', 'conflict:lpm-git']);
  assert.equal(await shown(), true);
});

test('a problem that returns after it was solved is new', async () => {
  await applied();
  await dismiss();
  w.mgr.boot();
  edit((reg) => { reg.restartNeeded = true; });
  assert.equal(await shown(), true, 'a second restart, with no state read in between');

  await conflicted();
  await dismiss();
  await w.mgr.abort({ name: 'lpm-git' }, w.log);
  await w.mgr.update({ name: 'lpm-git' }, w.log);
  assert.equal(await shown(), true, 'a second conflict');
});

test('a disabled plugin and a broken one are problems, and a repeat of either is new', async () => {
  await applied();
  w.mgr.boot();
  edit((reg) => { Object.assign(reg.plugins['lpm-npm'], { disabled: true, lastCrash: { at: 1 } }); });
  assert.deepEqual(await kinds(), ['disabled:lpm-npm']);
  await dismiss();
  edit((reg) => { reg.plugins['lpm-npm'].lastCrash = { at: 2 }; });
  assert.equal(await shown(), true, 'it crashed again');

  edit((reg) => { reg.plugins['lpm-npm'].disabled = false; });
  const gitDir = join(w.env.repoDir('lpm-npm'), '.git');
  renameSync(gitDir, `${gitDir}-away`);
  assert.deepEqual(await kinds(), ['broken:lpm-npm']);
  await dismiss();
  renameSync(`${gitDir}-away`, gitDir);
  assert.deepEqual(await problems(), []);
  renameSync(gitDir, `${gitDir}-away`);
  assert.equal(await shown(), true, 'broken again');
});
