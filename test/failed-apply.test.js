// A failed Apply records what dsh really uses: the card, Unlink and Delete must
// match what dsh will load, however far the Apply got before it failed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld } from './helpers.js';
import { createManager } from '../lib/actions.js';
import { loadRegistry } from '../lib/registry.js';
import { listTxns } from '../lib/txn.js';
import { snapshotSha } from '../lib/recovery.js';

const P = 'lpm-npm';
const CORE = '@deepseek-ai/dsh-fake-core';
let w;
beforeEach(() => { w = makeWorld(); delete process.env.LPM_FAIL_AT; });
afterEach(() => { delete process.env.LPM_FAIL_AT; w.cleanup(); });

const entry = (name) => loadRegistry(w.env.registryFile).plugins[name];
const card = async (name) => (await w.mgr.state(null, { fresh: true })).plugins.find((p) => p.name === name);
const liveSha = (name) => snapshotSha(realpathSync(w.env.stableLink(name)));
const spec = () => w.env.profilePackageJson().dependencies[P];
const corePath = () => join(w.nm, '@deepseek-ai', 'dsh-fake-core');

async function failApply(name, stage, message = /injected/) {
  process.env.LPM_FAIL_AT = stage;
  await assert.rejects(w.mgr.apply({ name }, w.log), message);
  delete process.env.LPM_FAIL_AT;
}

/** The fake dsh CLI now writes the profile and then exits non-zero. */
function breakCli() {
  const bin = w.env.dsh.bin;
  const good = readFileSync(bin, 'utf8');
  writeFileSync(bin, good.replace('const nm = path.join(pdir', "if (spec.startsWith('link:')) process.exit(1);\nconst nm = path.join(pdir"));
  return () => writeFileSync(bin, good);
}

async function newCommit(name) {
  writeFileSync(join(w.env.repoDir(name), 'index.js'), 'export const line = "two";\n');
  await w.mgr.commit({ name, message: 'two' }, w.log);
}

async function assertApplied(name) {
  assert.equal((await card(name)).status.id, 'APPLIED');
  assert.equal(entry(name).deployedSha, liveSha(name), 'the registry names the commit dsh will load');
  assert.equal(entry(name).probation?.sha, liveSha(name), 'new code is watched for crashes');
  assert.deepEqual(listTxns(w.env), []);
  await assert.rejects(w.mgr.deletePlugin({ name, confirmName: name }, w.log), { code: 'NOT_UNLINKED' });
}

test('first Apply: the dsh CLI edits the profile then fails, so the card says Applied and Unlink works', async () => {
  await w.mgr.migrate({ name: P }, w.log);
  breakCli();
  await assert.rejects(w.mgr.apply({ name: P }, w.log), { code: 'COMMAND_FAILED' });
  assert.equal(spec(), `link:${w.env.stableLink(P)}`);
  await assertApplied(P);
});

test('first Apply: after that failure Unlink gives dsh the original back and Delete then works', async () => {
  await w.mgr.migrate({ name: P }, w.log);
  const fix = breakCli();
  await assert.rejects(w.mgr.apply({ name: P }, w.log), { code: 'COMMAND_FAILED' });
  fix();
  await w.mgr.restore({ name: P }, w.log);
  assert.equal(spec(), '^1.0.0');
  await w.mgr.deletePlugin({ name: P, confirmName: P }, w.log);
  assert.equal(spec(), '^1.0.0');
});

test('first Apply: applying again after that failure finishes the install', async () => {
  await w.mgr.migrate({ name: P }, w.log);
  const fix = breakCli();
  await assert.rejects(w.mgr.apply({ name: P }, w.log), { code: 'COMMAND_FAILED' });
  fix();
  await w.mgr.apply({ name: P }, w.log);
  assert.equal(realpathSync(join(w.profileDir, 'node_modules', P)), realpathSync(w.env.stableLink(P)));
});

test('first Apply that fails before dsh is re-linked stays Not applied', async () => {
  await w.mgr.migrate({ name: P }, w.log);
  await failApply(P, 'activated');
  assert.equal((await card(P)).status.id, 'TRACKED');
  assert.equal(spec(), '^1.0.0');
  await w.mgr.deletePlugin({ name: P, confirmName: P }, w.log);
});

test('re-Apply that fails after the new code went live records the new commit', async () => {
  await w.mgr.migrate({ name: P }, w.log);
  await w.mgr.apply({ name: P }, w.log);
  const old = liveSha(P);
  await newCommit(P);
  await failApply(P, 'linking');
  assert.notEqual(liveSha(P), old);
  await assertApplied(P);
});

test('re-Apply that fails before the switch keeps recording the old commit', async () => {
  await w.mgr.migrate({ name: P }, w.log);
  await w.mgr.apply({ name: P }, w.log);
  const old = liveSha(P);
  await newCommit(P);
  await failApply(P, 'activate');
  assert.equal(entry(P).deployedSha, old);
  assert.equal(liveSha(P), old);
});

test('Built-in plugin: Apply that fails after the original was moved aside puts it back', async () => {
  await w.mgr.migrate({ name: CORE }, w.log);
  await failApply(CORE, 'core-backup');
  assert.ok(lstatSync(corePath()).isDirectory(), 'dsh still has the package');
  assert.ok(existsSync(join(corePath(), 'package.json')));
  assert.equal((await card(CORE)).status.id, 'TRACKED');
});

test('Built-in plugin: Apply that fails after dsh was linked records it, and Unlink works', async () => {
  await w.mgr.migrate({ name: CORE }, w.log);
  await failApply(CORE, 'linked');
  await assertApplied(CORE);
  await w.mgr.restore({ name: CORE }, w.log);
  assert.ok(lstatSync(corePath()).isDirectory());
});

test('Apply override closes its journal entry: the next start reports no recovery', async () => {
  await w.mgr.migrate({ name: CORE }, w.log);
  await w.mgr.apply({ name: CORE }, w.log);
  await w.mgr.applyDep({ name: CORE, dep: 'dep-x', range: '2.0.0' }, w.log);
  assert.deepEqual(listTxns(w.env), []);
  await createManager(w.env).startup(() => {});
  assert.deepEqual((loadRegistry(w.env.registryFile).notices ?? []).filter((n) => n.kind === 'crash-recovery' || /interrupted/.test(n.title)), []);
});
