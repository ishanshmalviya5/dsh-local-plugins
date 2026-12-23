// ADR 0001: no action commits your files. Apply, Update and Dependency overrides
// refuse while there are uncommitted edits, name the files and change nothing.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, makeTarball, g } from './helpers.js';
import { loadRegistry } from '../lib/registry.js';
import { createOps } from '../lib/ops.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => { w.cleanup(); });

const NAME = 'lpm-npm';
const reg = () => loadRegistry(w.env.registryFile).plugins[NAME];
const dir = () => w.env.repoDir(NAME);
const live = () => realpathSync(w.env.stableLink(NAME));

async function applied() {
  await w.mgr.migrate({ name: NAME, origin: 'npm' }, w.log);
  await w.mgr.apply({ name: NAME }, w.log);
}

/** A modified tracked file, an untracked file and one with a space in its name. */
function dirty() {
  writeFileSync(join(dir(), 'index.js'), 'export const line = "half";\n');
  writeFileSync(join(dir(), 'scratch.txt'), 'agent notes\n');
  writeFileSync(join(dir(), 'my notes.md'), 'more\n');
}

/** Everything an action could have touched. */
const observe = () => ({
  head: g(dir(), 'rev-parse', 'local'),
  status: g(dir(), 'status', '--porcelain', '--untracked-files=all'),
  live: live(),
  deployed: reg().deployedSha,
  pkg: readFileSync(join(dir(), 'package.json'), 'utf8'),
  overrides: reg().depOverrides ?? {},
  upstream: g(dir(), 'rev-parse', 'upstream'),
});

async function refuses(action) {
  const before = observe();
  await assert.rejects(action(), (err) => {
    assert.equal(err.code, 'UNCOMMITTED_EDITS');
    assert.equal(err.status, 409);
    for (const file of ['index.js', 'scratch.txt', 'my notes.md']) assert.ok(err.message.includes(file), `${file} is named in: ${err.message}`);
    assert.match(err.message, /Commit/);
    return true;
  });
  assert.deepEqual(observe(), before, 'nothing changed');
}

test('Apply refuses uncommitted edits: files named, nothing committed or deployed', async () => {
  await applied();
  dirty();
  await refuses(() => w.mgr.apply({ name: NAME }, w.log));
});

test('after Commit, Apply deploys the edits', async () => {
  await applied();
  dirty();
  await w.mgr.commit({ name: NAME, message: 'mine' }, w.log);
  await w.mgr.apply({ name: NAME }, w.log);
  assert.ok(existsSync(join(live(), 'scratch.txt')));
});

test('deploying an exact commit is still allowed with uncommitted edits, and leaves them alone', async () => {
  await applied();
  const sha = reg().deployedSha;
  dirty();
  const before = observe();
  await w.mgr.apply({ name: NAME, ref: sha }, w.log);
  assert.equal(observe().status, before.status);
  assert.equal(observe().head, before.head);
});

test('Update refuses uncommitted edits before it looks at the origin or merges', async () => {
  await applied();
  makeTarball(w.fixtures, NAME, '1.1.0', { 'index.js': 'export const line = "one";\n', 'extra.js': 'export {};\n' });
  await w.mgr.checkUpdates({}, w.log);
  dirty();
  await refuses(() => w.mgr.update({ name: NAME }, w.log));
  assert.equal(reg().update.available, true);
  assert.equal(reg().pending ?? null, null);
});

test('Dependency overrides refuse uncommitted edits: save, remove and apply', async () => {
  await applied();
  await w.mgr.setDep({ name: NAME, dep: 'dep-x', range: '2.0.0' }, w.log);
  dirty();
  await refuses(() => w.mgr.setDep({ name: NAME, dep: 'dep-x', range: '^2.0.0' }, w.log));
  await refuses(() => w.mgr.setDep({ name: NAME, dep: 'dep-x', range: null }, w.log));
  await refuses(() => w.mgr.applyDep({ name: NAME, dep: 'dep-x', range: '2.0.0' }, w.log));
  await refuses(() => w.mgr.applyDep({ name: NAME }, w.log));
});

test('a saved override commits package.json only', async () => {
  await applied();
  const { sha } = await w.mgr.setDep({ name: NAME, dep: 'dep-x', range: '2.0.0' }, w.log);
  assert.equal(g(dir(), 'show', '--name-only', '--format=', sha), 'package.json');
});

test('the refused operation says it is safe and what to do next', async () => {
  await applied();
  dirty();
  const ops = createOps();
  const op = ops.start('apply', NAME, (log) => w.mgr.apply({ name: NAME }, log), { action: 'apply', body: { name: NAME } });
  await op.promise;
  assert.equal(op.errorCode, 'UNCOMMITTED_EDITS');
  assert.match(op.advice.safe, /Nothing was changed/);
  assert.match(op.advice.next, /Commit/);
});

async function conflicted() {
  await applied();
  writeFileSync(join(dir(), 'index.js'), 'export const line = "mine";\n');
  await w.mgr.commit({ name: NAME, message: 'mine' }, w.log);
  makeTarball(w.fixtures, NAME, '1.2.0', { 'index.js': 'export const line = "theirs";\n', 'extra.js': 'export {};\n' });
  assert.equal((await w.mgr.update({ name: NAME }, w.log)).status, 'conflict');
  writeFileSync(join(reg().pending.worktree, 'index.js'), 'export const line = "both";\n');
  g(reg().pending.worktree, 'add', 'index.js');
}

test('Finish update commits the resolution and leaves unrelated uncommitted edits uncommitted', async () => {
  await conflicted();
  writeFileSync(join(dir(), 'scratch.txt'), 'agent notes\n');
  assert.equal((await w.mgr.finish({ name: NAME }, w.log)).status, 'merged');
  assert.match(g(dir(), 'show', 'local:index.js'), /both/);
  assert.equal(g(dir(), 'status', '--porcelain', '--untracked-files=all'), '?? scratch.txt');
});

test('Finish update refuses when it would overwrite uncommitted edits, and keeps the resolution', async () => {
  await conflicted();
  writeFileSync(join(dir(), 'extra.js'), 'my own extra\n');
  const head = g(dir(), 'rev-parse', 'local');
  await assert.rejects(w.mgr.finish({ name: NAME }, w.log), (err) => err.code === 'UNCOMMITTED_EDITS' && /extra\.js/.test(err.message) && /git stash/.test(err.message));
  assert.equal(g(dir(), 'rev-parse', 'local'), head);
  assert.equal(readFileSync(join(dir(), 'extra.js'), 'utf8'), 'my own extra\n');
  assert.ok(reg().pending, 'the resolution is still there to finish');
  g(dir(), 'stash', 'push', '-u');
  assert.equal((await w.mgr.finish({ name: NAME }, w.log)).status, 'merged');
});
