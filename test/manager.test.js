import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readlinkSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, basename } from 'node:path';
import { makeWorld, makeTarball, makeGitOrigin, g } from './helpers.js';
import { loadRegistry, saveRegistry } from '../lib/registry.js';
import { createOps } from '../lib/ops.js';
import { createManager } from '../lib/actions.js';
import { createEnv } from '../lib/env.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => { w.cleanup(); });

const CORE = '@deepseek-ai/dsh-fake-core';
const corePath = () => join(w.nm, '@deepseek-ai', 'dsh-fake-core');
const reg = () => loadRegistry(w.env.registryFile);
const live = (name) => realpathSync(w.env.stableLink(name));

test('createManager exposes the public manager facade', () => {
  const manager = createManager(w.env);
  const methods = [
    'boot', 'startup', 'healthy', 'cleanExit', 'repair', 'deletePlugin',
    'diskUsage', 'cleanup', 'setSettings', 'dismissNotice', 'dismissProblems', 'state', 'installed',
    'commits', 'agentDraft', 'recordWorkSession', 'features', 'featureDraft',
    'migrate', 'addNew', 'checkUpdates', 'prepareSquash', 'prepareFeatures', 'reapplyAll',
    'update', 'finish', 'setTrust', 'abort', 'apply', 'restore', 'commit',
    'applyDep', 'setDep', 'reset',
    'prepareReapply', 'reapplyDraft', 'claimReapply', 'reapplyRunning', 'reapplyStarted', 'reapplyFailed',
  ];
  assert.deepEqual(Object.keys(manager).sort(), [...methods].sort());
  for (const method of methods) assert.equal(typeof manager[method], 'function', method);
});

test('registry round-trips and writes atomically', () => {
  const file = join(w.base, 'r', 'registry.json');
  const entry = { name: 'a', kind: 'profile', source: { type: 'npm', name: 'a' }, custom: 'kept' };
  saveRegistry(file, { version: 2, plugins: { a: entry } });
  assert.deepEqual(loadRegistry(file).plugins.a, entry, 'unknown fields survive');
  assert.deepEqual(readdirSync(join(w.base, 'r')), ['registry.json']);
});

test('migrate core: pristine upstream + captured hand edit on local', async () => {
  await w.mgr.migrate({ name: CORE }, w.log);
  const dir = w.env.repoDir(CORE);
  assert.match(g(dir, 'log', '--format=%s', 'upstream'), /npm @deepseek-ai\/dsh-fake-core@1\.0\.0/);
  assert.match(g(dir, 'log', '-1', '--format=%s', 'local'), /pre-existing local edits/);
  assert.match(readFileSync(join(dir, 'lib/index.js'), 'utf8'), /hand edit/);
  const p = reg().plugins[CORE];
  assert.equal(p.kind, 'core');
  assert.equal(p.applied, false);
});

test('apply core: install dir becomes a link to the stable link; original backed up; restore puts it back', async () => {
  await w.mgr.migrate({ name: CORE }, w.log);
  await w.mgr.apply({ name: CORE }, w.log);
  assert.ok(lstatSync(corePath()).isSymbolicLink());
  assert.equal(readlinkSync(corePath()), w.env.stableLink(CORE));
  assert.match(basename(live(CORE)), /^@deepseek-ai__dsh-fake-core@[0-9a-f]{12}$/);
  // the snapshot resolves its deps through the shared node_modules
  assert.ok(existsSync(join(live(CORE), 'node_modules', 'dep-x', 'package.json')));
  const p = reg().plugins[CORE];
  assert.ok(existsSync(p.core.backup));
  assert.equal(reg().restartNeeded, true);

  await w.mgr.restore({ name: CORE }, w.log);
  assert.ok(!lstatSync(corePath()).isSymbolicLink());
  assert.match(readFileSync(join(corePath(), 'lib/index.js'), 'utf8'), /hand edit/);
  assert.equal(reg().plugins[CORE].applied, false);
  assert.ok(existsSync(w.env.repoDir(CORE)), 'repo stays tracked');
});

test('commit-only rule: uncommitted edits never reach the live snapshot; Apply deploys commits; snapshots pruned to 3', async () => {
  await w.mgr.migrate({ name: CORE }, w.log);
  await w.mgr.apply({ name: CORE }, w.log);
  const dir = w.env.repoDir(CORE);
  const first = live(CORE);
  writeFileSync(join(dir, 'lib/index.js'), 'export const v = 2;\n');
  assert.match(readFileSync(join(first, 'lib/index.js'), 'utf8'), /hand edit/, 'live code unchanged by working-tree edit');

  const st = await w.mgr.state();
  assert.equal(st.plugins[0].stats.uncommitted, 1);

  await w.mgr.commit({ name: CORE, message: 'v2' }, w.log);
  assert.equal((await w.mgr.state()).plugins[0].stats.notApplied, 1);
  await w.mgr.apply({ name: CORE }, w.log);
  assert.notEqual(live(CORE), first);
  assert.match(readFileSync(join(live(CORE), 'lib/index.js'), 'utf8'), /v = 2/);

  for (const n of [3, 4, 5]) {
    writeFileSync(join(dir, 'lib/index.js'), `export const v = ${n};\n`);
    await w.mgr.commit({ name: CORE, message: `v${n}` }, w.log);
    await w.mgr.apply({ name: CORE }, w.log);
  }
  const snaps = readdirSync(w.env.deployedDir).filter((e) => e.startsWith('@deepseek-ai__dsh-fake-core@'));
  assert.equal(snaps.length, 3);
  assert.ok(snaps.includes(basename(live(CORE))));

  // rollback to an older commit
  const { commits } = await w.mgr.commits({ name: CORE });
  await w.mgr.apply({ name: CORE, ref: commits[2].sha }, w.log);
  assert.equal(reg().plugins[CORE].deployedSha, commits[2].sha);
  assert.match(readFileSync(join(live(CORE), 'lib/index.js'), 'utf8'), /v = 3/);
});

test('profile plugin: migrate from npm, apply links the profile to the stable link, restore reinstalls the original spec', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  const pkg = JSON.parse(readFileSync(join(w.profileDir, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies['lpm-npm'], `link:${w.env.stableLink('lpm-npm')}`);
  // the fake CLI resolves the link like pnpm; we re-point it at the stable link
  assert.equal(readlinkSync(join(w.profileDir, 'node_modules', 'lpm-npm')), w.env.stableLink('lpm-npm'));

  await w.mgr.restore({ name: 'lpm-npm' }, w.log);
  const after = JSON.parse(readFileSync(join(w.profileDir, 'package.json'), 'utf8'));
  assert.equal(after.dependencies['lpm-npm'], '^1.0.0', 'the spec the profile had, not @latest');
  assert.equal(reg().plugins['lpm-npm'].applied, false);
  assert.ok(existsSync(w.env.stableLink('lpm-npm')), 'snapshots kept for a fast re-apply');
});

// dsh 0.2 only supplies peers to link targets it saw at boot, so a snapshot made live
// by a later link switch must find them itself.
test('every snapshot made live resolves its @deepseek-ai peers to the copy in the dsh install', async () => {
  const PEER = '@deepseek-ai/dsh-base';
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const repo = w.env.repoDir('lpm-npm');
  const pkg = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const peerDependencies = { [PEER]: '*', '@deepseek-ai/not-installed': '*', 'dep-x': '*' };
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ ...pkg, peerDependencies }));
  g(repo, 'commit', '-qam', 'declare peers');
  // as a plugin's own import would be resolved from the live snapshot
  const resolved = (name) => realpathSync(createRequire(join(live('lpm-npm'), 'index.js')).resolve(`${name}/package.json`));
  const runtimeCopy = realpathSync(join(w.nm, PEER, 'package.json'));

  const first = (await w.mgr.apply({ name: 'lpm-npm' }, w.log)).deployedSha;
  assert.equal(resolved(PEER), runtimeCopy);
  assert.throws(() => resolved('@deepseek-ai/not-installed'), /Cannot find/);
  assert.throws(() => resolved('dep-x'), /Cannot find/, 'only the runtime\'s own scope is linked');

  // a snapshot built before these links existed gets them when it is made live again
  rmSync(join(live('lpm-npm'), 'node_modules'), { recursive: true, force: true });
  writeFileSync(join(repo, 'index.js'), 'export const line = "two";\n');
  g(repo, 'commit', '-qam', 'two');
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm', sha: first }, w.log);
  assert.equal(resolved(PEER), runtimeCopy);
});

test('npm update, clean: merged into local, nothing deployed until Apply', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  const deployed = reg().plugins['lpm-npm'].deployedSha;
  makeTarball(w.fixtures, 'lpm-npm', '1.1.0', { 'index.js': 'export const line = "one";\n', 'extra.js': 'export {};\n' });
  await w.mgr.checkUpdates({}, w.log);
  assert.equal(reg().plugins['lpm-npm'].update.available, true);
  const r = await w.mgr.update({ name: 'lpm-npm' }, w.log);
  assert.equal(r.status, 'merged');
  assert.ok(existsSync(join(w.env.repoDir('lpm-npm'), 'extra.js')));
  assert.equal(reg().plugins['lpm-npm'].deployedSha, deployed);
  assert.ok(!existsSync(join(live('lpm-npm'), 'extra.js')));
});

test('npm update with conflict: pending worktree, live untouched, finish requires resolution; abort leaves local unchanged', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const dir = w.env.repoDir('lpm-npm');
  writeFileSync(join(dir, 'index.js'), 'export const line = "mine";\n');
  await w.mgr.commit({ name: 'lpm-npm', message: 'mine' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  const liveBefore = live('lpm-npm');
  makeTarball(w.fixtures, 'lpm-npm', '1.2.0', { 'index.js': 'export const line = "theirs";\n' });

  const r = await w.mgr.update({ name: 'lpm-npm' }, w.log);
  assert.equal(r.status, 'conflict');
  assert.deepEqual(r.conflicts, ['index.js']);
  const p = reg().plugins['lpm-npm'];
  assert.ok(existsSync(p.pending.worktree));
  assert.equal(live('lpm-npm'), liveBefore);

  await assert.rejects(w.mgr.finish({ name: 'lpm-npm' }, w.log), /conflict markers remain/);
  writeFileSync(join(p.pending.worktree, 'index.js'), 'export const line = "mine+theirs";\n');
  g(p.pending.worktree, 'add', 'index.js');
  const fin = await w.mgr.finish({ name: 'lpm-npm' }, w.log);
  assert.equal(fin.status, 'merged');
  assert.match(readFileSync(join(dir, 'index.js'), 'utf8'), /mine\+theirs/);
  assert.equal(reg().plugins['lpm-npm'].pending, null);
  assert.ok(!existsSync(p.pending.worktree));

  // abort path
  writeFileSync(join(dir, 'index.js'), 'export const line = "mine again";\n');
  await w.mgr.commit({ name: 'lpm-npm' }, w.log);
  makeTarball(w.fixtures, 'lpm-npm', '1.3.0', { 'index.js': 'export const line = "theirs again";\n' });
  const head = g(dir, 'rev-parse', 'local');
  assert.equal((await w.mgr.update({ name: 'lpm-npm' }, w.log)).status, 'conflict');
  await w.mgr.abort({ name: 'lpm-npm' }, w.log);
  assert.equal(g(dir, 'rev-parse', 'local'), head);
  assert.equal(reg().plugins['lpm-npm'].pending, null);
  assert.equal(reg().plugins['lpm-npm'].update.available, true);
});

test('a plugin with a conflicted update can be unlinked; the half-done resolution stays and can still be finished', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const dir = w.env.repoDir('lpm-npm');
  writeFileSync(join(dir, 'index.js'), 'export const line = "mine";\n');
  await w.mgr.commit({ name: 'lpm-npm', message: 'mine' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  makeTarball(w.fixtures, 'lpm-npm', '1.2.0', { 'index.js': 'export const line = "theirs";\n' });
  assert.equal((await w.mgr.update({ name: 'lpm-npm' }, w.log)).status, 'conflict');
  const { worktree } = reg().plugins['lpm-npm'].pending;
  writeFileSync(join(worktree, 'index.js'), 'export const line = "mine+theirs";\n'); // resolved, not yet finished
  g(worktree, 'add', 'index.js');

  await w.mgr.restore({ name: 'lpm-npm' }, w.log);

  assert.equal(w.env.profilePackageJson().dependencies['lpm-npm'], '^1.0.0', 'dsh loads the original');
  assert.equal(readFileSync(join(worktree, 'index.js'), 'utf8'), 'export const line = "mine+theirs";\n');
  const card = (await w.mgr.state(null)).plugins[0];
  assert.equal(card.status.id, 'CONFLICT');
  assert.equal(card.applied, false);

  assert.equal((await w.mgr.finish({ name: 'lpm-npm' }, w.log)).status, 'merged');
  assert.match(readFileSync(join(dir, 'index.js'), 'utf8'), /mine\+theirs/);
});

test('git origin: add new, build on apply; a failing build leaves the live link alone', async () => {
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  await w.mgr.apply({ name: 'lpm-git', allowScripts: true }, w.log);
  assert.ok(existsSync(join(live('lpm-git'), 'built.txt')), 'build script ran in the snapshot');
  const good = live('lpm-git');

  const dir = w.env.repoDir('lpm-git');
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  pkg.scripts.build = 'node -e "process.exit(3)"';
  writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
  await w.mgr.commit({ name: 'lpm-git' }, w.log);
  await assert.rejects(w.mgr.apply({ name: 'lpm-git', allowScripts: true }, w.log), /exited 3/);
  assert.equal(live('lpm-git'), good);
  assert.match(reg().plugins['lpm-git'].lastError, /exited 3/);
});

test('git origin update: new upstream commit merges cleanly', async () => {
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  writeFileSync(join(origin.work, 'feature.js'), 'export {};\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'feature');
  g(origin.work, 'push', '-q', 'origin', 'main');
  await w.mgr.checkUpdates({ names: ['lpm-git'] }, w.log);
  assert.equal(reg().plugins['lpm-git'].update.available, true);
  assert.equal((await w.mgr.update({ name: 'lpm-git', allowScripts: true }, w.log)).status, 'merged');
  assert.ok(existsSync(join(w.env.repoDir('lpm-git'), 'feature.js')));
});

test('prepareSquash resolves the newest git release without moving local or touching its worktree', async () => {
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  const dir = w.env.repoDir('lpm-git');
  writeFileSync(join(dir, 'custom.js'), 'export const custom = true;\n');
  await w.mgr.commit({ name: 'lpm-git', message: 'custom' }, w.log);
  writeFileSync(join(dir, 'uncommitted.txt'), 'keep this work\n');
  const localBefore = g(dir, 'rev-parse', 'local');
  const statusBefore = g(dir, 'status', '--porcelain');

  const pkg = JSON.parse(readFileSync(join(origin.work, 'package.json'), 'utf8'));
  pkg.version = '1.1.0';
  writeFileSync(join(origin.work, 'package.json'), JSON.stringify(pkg));
  writeFileSync(join(origin.work, 'latest-upstream.txt'), 'git release\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'release 1.1.0');
  g(origin.work, 'tag', 'v1.1.0');
  g(origin.work, 'push', '-q', 'origin', 'main', 'v1.1.0');

  await w.mgr.prepareSquash({ name: 'lpm-git' }, w.log);

  assert.equal(g(dir, 'rev-parse', 'local'), localBefore);
  assert.equal(g(dir, 'status', '--porcelain'), statusBefore);
  assert.equal(g(dir, 'rev-parse', 'upstream'), g(origin.work, 'rev-parse', 'v1.1.0'));
  assert.equal(reg().plugins['lpm-git'].upstreamVersion, 'v1.1.0');
  assert.equal(reg().plugins['lpm-git'].update.available, false);
  assert.equal(g(dir, 'show', 'upstream:latest-upstream.txt'), 'git release');
  assert.throws(() => g(dir, 'show', 'local:latest-upstream.txt'));
});

test('prepareFeatures preserves the pending upstream update after refreshing the replay base', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  makeTarball(w.fixtures, 'lpm-npm', '1.1.0', {
    'index.js': 'export const line = "one";\n',
    'latest.txt': 'latest\n',
  });
  const local = g(w.env.repoDir('lpm-npm'), 'rev-parse', 'local');
  const result = await w.mgr.prepareFeatures({ name: 'lpm-npm' }, w.log);

  assert.equal(result.updateAvailable, true);
  assert.equal(reg().plugins['lpm-npm'].update.available, true);
  assert.equal(reg().plugins['lpm-npm'].upstreamVersion, '1.1.0');
  assert.equal(g(w.env.repoDir('lpm-npm'), 'rev-parse', 'local'), local);
});

test('dependency override is a commit on local and needs Apply', async () => {
  await w.mgr.migrate({ name: CORE }, w.log);
  await w.mgr.setDep({ name: CORE, dep: 'dep-x', range: 'latest' }, w.log);
  const dir = w.env.repoDir(CORE);
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies['dep-x'], 'latest');
  assert.match(g(dir, 'log', '-1', '--format=%s'), /dependency override dep-x -> latest/);
  // installed dep-x (2.0.0) already matches "latest" -> no npm install needed
  await w.mgr.apply({ name: CORE }, w.log);
  assert.ok(w.logs.some((l) => /dep-x already 2\.0\.0/.test(l)));
  await w.mgr.setDep({ name: CORE, dep: 'dep-x', range: null }, w.log);
  assert.equal(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies['dep-x'], '^1.0.0');
});

test('boot detects a dsh upgrade that reset a core link; reapplyAll leaves the built-in stock', async () => {
  await w.mgr.migrate({ name: CORE }, w.log);
  await w.mgr.apply({ name: CORE }, w.log);
  // simulate `npm i -g @deepseek-ai/dsh@1.1.0`: real dir back, new version
  const { rmSync, cpSync } = await import('node:fs');
  rmSync(corePath());
  cpSync(reg().plugins[CORE].core.backup, corePath(), { recursive: true });
  const env2 = createEnv({ dshHome: w.dshHome, profile: 'web', dsh: { ...w.env.dsh, version: '1.1.0' } });
  const mgr2 = createManager(env2);
  const booted = mgr2.boot();
  assert.deepEqual(booted.upgrade, { from: '1.0.0', to: '1.1.0', lost: 1 });
  assert.equal(booted.plugins[CORE].linkLost, true);
  await mgr2.reapplyAll(w.log);
  assert.ok(!lstatSync(corePath()).isSymbolicLink());
  assert.equal(reg().plugins[CORE].linkLost, true);
  assert.equal(reg().upgrade, null);
  assert.equal(reg().dshVersion, '1.1.0');
});

test('ops queue is single-flight', async () => {
  const ops = createOps();
  let release;
  const op = ops.start('a', null, () => new Promise((r) => { release = r; }));
  assert.throws(() => ops.start('b', null, () => {}), /busy/);
  await new Promise((r) => setImmediate(r));
  release();
  await op.promise;
  assert.equal(ops.last().status, 'ok');
  ops.start('c', null, () => {});
});

test('reapply all preserves registry settings changed while it runs', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const reapply = w.mgr.reapplyAll(w.log);
  await w.mgr.setSettings({ keepSnapshots: 7 });
  await reapply;
  assert.equal(loadRegistry(w.env.registryFile).settings.keepSnapshots, 7);
});

test('reapply all never checks an origin', async () => {
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  await w.mgr.setTrust({ name: 'lpm-git', trust: true }, w.log);
  await w.mgr.apply({ name: 'lpm-git' }, w.log);
  writeFileSync(join(origin.work, 'new.js'), 'export const newest = true;\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'new release');
  g(origin.work, 'push', '-q', 'origin', 'main');

  const lines = [];
  await w.mgr.reapplyAll((line) => lines.push(line));
  assert.equal(lines.filter((line) => line.startsWith('lpm-git: update available')).length, 0);
  assert.equal(loadRegistry(w.env.registryFile).plugins['lpm-git'].update, null);
});

test('reapply all preserves a newer concurrent update check', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const started = w.mgr.reapplyAll(w.log);
  const concurrent = loadRegistry(w.env.registryFile);
  const checkedAt = Date.now() + 60_000;
  concurrent.plugins['lpm-npm'].update = { available: true, target: 'concurrent-target', checkedAt, error: null };
  saveRegistry(w.env.registryFile, concurrent);
  await started;
  assert.deepEqual(loadRegistry(w.env.registryFile).plugins['lpm-npm'].update, {
    available: true,
    target: 'concurrent-target',
    checkedAt,
    error: null,
  });
});

test('reapply all merges nothing, so an update found meanwhile stays available', async () => {
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  await w.mgr.setTrust({ name: 'lpm-git', trust: true }, w.log);
  writeFileSync(join(origin.work, 'release.js'), 'export const release = true;\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'release');
  g(origin.work, 'push', '-q', 'origin', 'main');

  const started = w.mgr.reapplyAll(w.log);
  const concurrent = loadRegistry(w.env.registryFile);
  const mergedTarget = g(origin.work, 'rev-parse', 'HEAD');
  concurrent.plugins['lpm-git'].update = {
    available: true,
    target: mergedTarget,
    checkedAt: Date.now() + 60_000,
    error: null,
  };
  saveRegistry(w.env.registryFile, concurrent);
  await started;

  assert.equal(loadRegistry(w.env.registryFile).plugins['lpm-git'].update.available, true);
});

test('reapply all preserves a concurrent check for a newer release', async () => {
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  await w.mgr.setTrust({ name: 'lpm-git', trust: true }, w.log);
  writeFileSync(join(origin.work, 'release-v2.js'), 'export const release = 2;\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'release v2');
  g(origin.work, 'push', '-q', 'origin', 'main');

  const started = w.mgr.reapplyAll(w.log);
  const concurrent = loadRegistry(w.env.registryFile);
  const newer = {
    available: true,
    target: 'release-v3-sha',
    checkedAt: Date.now() + 60_000,
    error: null,
  };
  concurrent.plugins['lpm-git'].update = newer;
  saveRegistry(w.env.registryFile, concurrent);
  await started;

  assert.deepEqual(loadRegistry(w.env.registryFile).plugins['lpm-git'].update, newer);
});

test('agent drafts point at the repo, or at the update worktree for conflicts', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const d = w.mgr.agentDraft({ name: 'lpm-npm' });
  assert.equal(d.path, w.env.repoDir('lpm-npm'));
  assert.match(d.text, /dsh only runs committed code/);
  assert.throws(() => w.mgr.agentDraft({ name: 'lpm-npm', mode: 'conflict' }), /no pending update/);
});

test('git origin with release tags: updates follow the newest stable tag, not branch commits', async () => {
  const origin = makeGitOrigin(w.base, 'lpm-tagged');
  g(origin.work, 'tag', 'v1.0.0');
  writeFileSync(join(origin.work, 'unreleased.js'), 'export {};\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'unreleased work');
  g(origin.work, 'push', '-q', '--tags', 'origin', 'main');

  // added from its URL, it starts at the newest release, not the branch tip
  await w.mgr.addNew({ input: origin.url }, w.log);
  const dir = w.env.repoDir('lpm-tagged');
  assert.ok(!existsSync(join(dir, 'unreleased.js')), 'starts at v1.0.0, not the unreleased tip');

  // an untagged commit on main is not an update
  await w.mgr.checkUpdates({ names: ['lpm-tagged'] }, w.log);
  assert.equal(reg().plugins['lpm-tagged'].update.available, false);

  // a pre-release does not beat the stable line
  g(origin.work, 'tag', 'v1.1.0-beta.1');
  g(origin.work, 'push', '-q', '--tags', 'origin');
  await w.mgr.checkUpdates({ names: ['lpm-tagged'] }, w.log);
  assert.equal(reg().plugins['lpm-tagged'].update.available, false);

  // a new stable release is offered by tag name and merges exactly that tag
  writeFileSync(join(origin.work, 'released.js'), 'export {};\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'release 1.1.0');
  g(origin.work, 'tag', 'v1.1.0');
  writeFileSync(join(origin.work, 'after-release.js'), 'export {};\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'post-release work');
  g(origin.work, 'push', '-q', '--tags', 'origin', 'main');
  await w.mgr.checkUpdates({ names: ['lpm-tagged'] }, w.log);
  assert.deepEqual([reg().plugins['lpm-tagged'].update.available, reg().plugins['lpm-tagged'].update.target], [true, 'v1.1.0']);
  assert.equal((await w.mgr.update({ name: 'lpm-tagged', allowScripts: true }, w.log)).status, 'merged');
  assert.ok(existsSync(join(dir, 'released.js')) && existsSync(join(dir, 'unreleased.js')), 'got v1.1.0 (which contains the earlier commit)');
  assert.ok(!existsSync(join(dir, 'after-release.js')), 'post-release commits are not pulled');
  assert.equal(reg().plugins['lpm-tagged'].upstreamVersion, 'v1.1.0');
});

test('applyDep saves, applies and verifies an override end to end', async () => {
  const { mkdirSync } = await import('node:fs');
  const depDir = join(w.base, 'deps', 'dep-v');
  mkdirSync(depDir, { recursive: true });
  writeFileSync(join(depDir, 'package.json'), JSON.stringify({ name: 'dep-v', version: '2.0.0', main: 'index.js' }));
  writeFileSync(join(depDir, 'index.js'), 'module.exports = 2;\n');
  makeTarball(w.fixtures, 'lpm-av', '1.0.0', { 'index.js': 'export {};\n', 'package.json': { name: 'lpm-av', version: '1.0.0', type: 'module', main: 'index.js' } });
  await w.mgr.addNew({ input: 'lpm-av' }, w.log);
  const range = `file:${depDir}`;
  const r = await w.mgr.applyDep({ name: 'lpm-av', dep: 'dep-v', range, allowScripts: true }, w.log);
  assert.equal(r.verified, true);
  const p = reg().plugins['lpm-av'];
  assert.equal(p.overrideCheck.ok, true);
  assert.equal(p.overrideCheck.sha, p.deployedSha);
  assert.equal(p.overrideCheck.results[0].installed, '2.0.0');
  await assert.rejects(w.mgr.applyDep({ name: 'lpm-av', dep: '--bad', range }, w.log), /valid npm package name/);
});
