// Finish update needs every conflicted file marked resolved (`git add` / `git rm`),
// then applies the same package and dsh checks as a clean update.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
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
const work = () => reg().pending.worktree;
const head = () => g(dir(), 'rev-parse', 'local');
const inWork = (file) => join(work(), file);

/** Commit `mine` on top of 1.0.0 (plus `base`), then update to 1.1.0 = `theirs`, which conflicts. */
async function conflict({ base = {}, mine, theirs }) {
  if (Object.keys(base).length) {
    makeTarball(w.fixtures, NAME, '1.0.0', { 'index.js': 'export const line = "one";\n', ...base });
    for (const [file, content] of Object.entries(base)) writeFileSync(join(w.profileDir, 'node_modules', NAME, file), content);
  }
  await w.mgr.migrate({ name: NAME, origin: 'npm' }, w.log);
  for (const [file, content] of Object.entries(mine)) writeFileSync(join(dir(), file), content);
  await w.mgr.commit({ name: NAME, message: 'mine' }, w.log);
  makeTarball(w.fixtures, NAME, '1.1.0', theirs);
  assert.equal((await w.mgr.update({ name: NAME }, w.log)).status, 'conflict');
}

const finish = () => w.mgr.finish({ name: NAME }, w.log);

/** Finish is refused, names the file and how to mark it, and leaves local and the pending update alone. */
async function blocked(file) {
  const before = head();
  await assert.rejects(finish(), (err) => err.message.includes(file) && /git add/.test(err.message) && /git rm/.test(err.message));
  assert.equal(head(), before);
  assert.ok(reg().pending, 'the update is still pending');
}

// upstream removed extra.js, which I had changed: no markers anywhere
const modifyDelete = () => conflict({
  base: { 'extra.js': 'export const x = 1;\n' },
  mine: { 'extra.js': 'export const x = 2; // mine\n' },
  theirs: { 'index.js': 'export const line = "two";\n' },
});

test('an unresolved deleted-file conflict blocks Finish update; git rm resolves it', async () => {
  await modifyDelete();
  await blocked('extra.js');
  g(work(), 'rm', '-q', 'extra.js');
  assert.equal((await finish()).status, 'merged');
  assert.equal(g(dir(), 'ls-tree', '--name-only', 'local', 'extra.js'), '');
});

test('deleting the file without git rm is not enough', async () => {
  await modifyDelete();
  rmSync(inWork('extra.js'));
  await blocked('extra.js');
});

test('keeping the deleted file takes git add', async () => {
  await modifyDelete();
  g(work(), 'add', 'extra.js');
  assert.equal((await finish()).status, 'merged');
  assert.match(g(dir(), 'show', 'local:extra.js'), /mine/);
});

test('an unresolved binary conflict blocks Finish update until it is marked resolved', async () => {
  await conflict({ base: { 'icon.bin': 'a\0base\n' }, mine: { 'icon.bin': 'a\0mine\n' }, theirs: { 'index.js': 'export const line = "one";\n', 'icon.bin': 'a\0theirs\n' } });
  await blocked('icon.bin');
  writeFileSync(inWork('icon.bin'), 'a\0both\n');
  await blocked('icon.bin');
  g(work(), 'add', 'icon.bin');
  assert.equal((await finish()).status, 'merged');
  assert.equal(readFileSync(join(dir(), 'icon.bin'), 'utf8'), 'a\0both\n');
});

const textConflict = (theirs = {}) => conflict({
  mine: { 'index.js': 'export const line = "mine";\n' },
  theirs: { 'index.js': 'export const line = "theirs";\n', ...theirs },
});

test('a text file edited by hand also has to be marked resolved', async () => {
  await textConflict();
  writeFileSync(inWork('index.js'), 'export const line = "both";\n');
  await blocked('index.js');
  g(work(), 'add', 'index.js');
  assert.equal((await finish()).status, 'merged');
});

const resolveText = () => {
  writeFileSync(inWork('index.js'), 'export const line = "both";\n');
  g(work(), 'add', 'index.js');
};

/** The check of a clean update, run by Finish: refused with `code`, the resolution kept, Abort suggested. */
async function refusedByCheck(code) {
  resolveText();
  const before = head();
  const ops = createOps();
  const op = ops.start('finish update', NAME, finish, { action: 'finish', body: { name: NAME } });
  await op.promise;
  assert.equal(op.errorCode, code);
  assert.match(op.advice.next, /Abort/);
  assert.equal(head(), before);
  assert.ok(reg().pending);
  assert.ok(existsSync(inWork('index.js')), 'the resolution is kept');
  await w.mgr.abort({ name: NAME }, w.log);
  assert.equal(head(), before);
}

const manifest = (extra) => ({ name: NAME, version: '1.1.0', type: 'module', main: 'index.js', ...extra });

test('a package renamed upstream is caught after a conflict too', async () => {
  await textConflict({ 'package.json': manifest({ name: 'totally-renamed' }) });
  await refusedByCheck('PACKAGE_RENAMED');
});

test('an unsupported dsh requirement is caught after a conflict too', async () => {
  await textConflict({ 'package.json': manifest({ dsh: { manifestVersion: 99 } }) });
  await refusedByCheck('INCOMPATIBLE_MANIFEST');
});

test('the Fix-with-agent prompt asks for every file to be marked, and following it lets Finish through', async () => {
  await modifyDelete();
  const { path, text } = w.mgr.agentDraft({ name: NAME, mode: 'conflict' });
  assert.match(text, /git add/);
  assert.match(text, /git rm/);
  g(path, 'rm', '-q', 'extra.js');
  assert.equal((await finish()).status, 'merged');
});

test('Finish refuses when the merge was aborted in the update worktree', async () => {
  await conflict({ mine: { 'index.js': 'export const line = "mine";\n' }, theirs: { 'index.js': 'export const line = "theirs";\n' } });
  const before = head();
  g(work(), 'merge', '--abort');
  await assert.rejects(finish(), /aborted or reset/);
  assert.equal(head(), before);
  assert.ok(reg().pending, 'the update is still pending');
});
