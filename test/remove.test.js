import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, makeTarball, g } from './helpers.js';
import { loadRegistry, saveRegistry } from '../lib/registry.js';
import { createOps } from '../lib/ops.js';
import { adviceFor, failureTitle } from '../lib/messages.js';
import { createEnv } from '../lib/env.js';
import { createManager } from '../lib/actions.js';

let w;
beforeEach(() => { w = makeWorld(); delete process.env.LPM_FAIL_AT; });
afterEach(() => { delete process.env.LPM_FAIL_AT; delete process.env.LPM_KEEP_SNAPSHOTS; w.cleanup(); });
const reg = () => loadRegistry(w.env.registryFile);
const repo = (n) => w.env.repoDir(n);
let n = 0;
async function edit(name, text = `v${++n}`) {
  writeFileSync(join(repo(name), 'index.js'), `export const line = ${JSON.stringify(text)};\n`);
  await w.mgr.commit({ name, message: text }, w.log);
}
const trashEntries = () => { try { return readdirSync(w.env.trashDir); } catch { return []; } };

test('Delete: needs the typed name, refuses while applied, then moves the repo (commits and all) to the trash', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await edit('lpm-npm', 'precious work');
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);

  await assert.rejects(w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'nope' }, w.log), (e) => e.code === 'CONFIRMATION_MISMATCH' && e.status === 400);
  await assert.rejects(w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log), (e) => e.code === 'NOT_UNLINKED' && /Unlink it first/.test(e.message));
  assert.ok(existsSync(repo('lpm-npm')), 'nothing moved');

  await w.mgr.restore({ name: 'lpm-npm' }, w.log);        // "Unlink"
  const r = await w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log);
  assert.ok(!existsSync(repo('lpm-npm')));
  assert.ok(existsSync(r.trash) && r.trash.startsWith(w.env.trashDir));
  assert.match(g(r.trash, 'log', '-1', '--format=%s', 'local'), /precious work/, 'every commit is in the trash');
  assert.deepEqual(Object.keys(reg().plugins), []);
  assert.ok(!existsSync(w.env.stableLink('lpm-npm')), 'deployment link gone');
  assert.deepEqual(readdirSync(w.env.deployedDir).filter((x) => x.startsWith('lpm-npm@')), [], 'snapshots gone');
  const note = reg().notices.find((x) => /removed from the list/.test(x.title));
  assert.ok(note && note.message.includes(r.trash));
  assert.equal(note.plugin, null);
});

test('Delete is refused during an unfinished update', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const r = reg(); r.plugins['lpm-npm'].pending = { worktree: join(w.env.workDir, 'x'), branch: 'b', conflicts: ['a'], target: '2' };
  (await import('../lib/registry.js')).saveRegistry(w.env.registryFile, r);
  await assert.rejects(w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log), (e) => e.code === 'INVALID_STATE_CONFLICT');
});

test('moving the repo back from the trash and running Repair tracks it again (not applied)', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await edit('lpm-npm', 'keep me');
  const { trash } = await w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log);
  renameSync(trash, repo('lpm-npm'));
  await w.mgr.repair(w.log);
  const p = reg().plugins['lpm-npm'];
  assert.ok(p && p.applied === false && p.kind === 'profile');
  assert.match(g(repo('lpm-npm'), 'log', '-1', '--format=%s', 'local'), /keep me/);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);          // and it is fully usable
  assert.equal(reg().plugins['lpm-npm'].applied, true);
});

test('crash during Delete: before the move nothing changed; after the move Repair finishes the removal and tells you where the repo is', async () => {
  for (const [stage, expectGone] of [['moving', false], ['moved', true]]) {
    const w2 = makeWorld();
    try {
      await w2.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w2.log);
      process.env.LPM_FAIL_AT = `${stage}:crash`;
      await assert.rejects(w2.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w2.log), /injected crash/);
      delete process.env.LPM_FAIL_AT;
      await w2.mgr.repair(w2.log);
      const r = loadRegistry(w2.env.registryFile);
      if (expectGone) {
        assert.deepEqual(Object.keys(r.plugins), [], `${stage}: removal completed`);
        assert.equal(readdirSync(w2.env.trashDir).length, 1);
        assert.ok(r.notices.some((x) => /Move that folder back/.test(x.message)));
      } else {
        assert.ok(r.plugins['lpm-npm'] && existsSync(w2.env.repoDir('lpm-npm')), `${stage}: plugin intact`);
      }
    } finally { delete process.env.LPM_FAIL_AT; w2.cleanup(); }
  }
});

test('disk usage: per plugin repo / snapshots / worktrees / backups, plus the trash and a total', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await edit('lpm-npm');
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  const u = await w.mgr.diskUsage();
  const p = u.plugins['lpm-npm'];
  assert.ok(p.repo > 0 && p.snapshots > 0 && p.snapshotCount === 1);
  assert.equal(p.total, p.repo + p.snapshots + p.worktrees + p.backups);
  assert.equal(u.trash, 0);
  assert.equal(u.total, p.total + u.trash);
  await w.mgr.restore({ name: 'lpm-npm' }, w.log);
  await w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log);
  const after = await w.mgr.diskUsage();
  assert.ok(after.trash > 0, 'the trash is counted');
  assert.deepEqual(after.plugins, {});
});

test('cleanup previews first, then removes only snapshots beyond retention (never live or rollback target)', async () => {
  process.env.LPM_KEEP_SNAPSHOTS = '6';
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const shas = [];
  for (let i = 0; i < 5; i++) { await edit('lpm-npm'); await w.mgr.apply({ name: 'lpm-npm' }, w.log); shas.push(reg().plugins['lpm-npm'].deployedSha.slice(0, 12)); }
  const have = () => readdirSync(w.env.deployedDir).filter((x) => x.startsWith('lpm-npm@')).map((x) => x.slice(8));
  assert.equal(have().length, 5);

  process.env.LPM_KEEP_SNAPSHOTS = '2';
  const preview = await w.mgr.cleanup({}, w.log);
  assert.equal(preview.executed, false);
  assert.equal(preview.snapshots.length, 3);
  assert.ok(preview.bytes > 0);
  assert.equal(have().length, 5, 'a preview changes nothing');

  const done = await w.mgr.cleanup({ execute: true }, w.log);
  assert.equal(done.executed, true);
  assert.deepEqual(have().sort(), [shas[4], shas[3]].sort(), 'live (newest) and the rollback target (previous) survive');
  assert.equal((await w.mgr.cleanup({ execute: true }, w.log)).snapshots.length, 0, 'idempotent');
});

test('at the smallest setting, cleanup keeps the running and the previous version, also after rolling back', async () => {
  process.env.LPM_KEEP_SNAPSHOTS = '6';
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const shas = [];
  for (let i = 0; i < 3; i++) { await edit('lpm-npm'); await w.mgr.apply({ name: 'lpm-npm' }, w.log); shas.push(reg().plugins['lpm-npm'].deployedSha); }
  const have = () => readdirSync(w.env.deployedDir).filter((x) => x.startsWith('lpm-npm@')).map((x) => x.slice(8)).sort();
  const short = (...xs) => xs.map((x) => x.slice(0, 12)).sort();
  await w.mgr.apply({ name: 'lpm-npm', ref: shas[0] }, w.log); // running: the oldest folder; previous: the newest

  process.env.LPM_KEEP_SNAPSHOTS = '1';
  await w.mgr.cleanup({ execute: true }, w.log);
  assert.deepEqual(have(), short(shas[0], shas[2]));
});

test('at the smallest setting, Apply and then cleanup keep the version that was running before', async () => {
  process.env.LPM_KEEP_SNAPSHOTS = '1';
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const shas = [];
  for (let i = 0; i < 3; i++) { await edit('lpm-npm'); await w.mgr.apply({ name: 'lpm-npm' }, w.log); shas.push(reg().plugins['lpm-npm'].deployedSha.slice(0, 12)); }
  await w.mgr.cleanup({ execute: true }, w.log);
  const have = readdirSync(w.env.deployedDir).filter((x) => x.startsWith('lpm-npm@')).map((x) => x.slice(8));
  assert.deepEqual(have.sort(), [shas[1], shas[2]].sort());
});

/** An Update that stopped on a conflict, followed by a damaged and rebuilt registry. */
async function conflictThenRebuild() {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await edit('lpm-npm', 'mine');
  makeTarball(w.fixtures, 'lpm-npm', '1.2.0', { 'index.js': 'export const line = "theirs";\n' });
  assert.equal((await w.mgr.update({ name: 'lpm-npm' }, w.log)).status, 'conflict');
  const work = reg().plugins['lpm-npm'].pending.worktree;
  writeFileSync(w.env.registryFile, '{oops');
  return work;
}

for (const [how, resolve] of [
  ['edited', () => {}],
  ['staged', (work) => g(work, 'add', 'index.js')],
  ['committed', (work) => { g(work, 'add', 'index.js'); g(work, 'commit', '-q', '--no-edit'); }],
]) {
  test(`cleanup after a registry rebuild keeps a folder with ${how} conflict resolutions`, async () => {
    const work = await conflictThenRebuild();
    writeFileSync(join(work, 'index.js'), 'export const line = "resolved";\n');
    resolve(work);
    await w.mgr.repair(w.log);
    assert.equal(reg().plugins['lpm-npm'].pending, null, 'the rebuild lost the pending update');

    assert.deepEqual((await w.mgr.cleanup({}, w.log)).snapshots, []);
    await w.mgr.cleanup({ execute: true }, w.log);
    assert.equal(readFileSync(join(work, 'index.js'), 'utf8'), 'export const line = "resolved";\n');
    const issue = (await w.mgr.state(null)).issues.find((i) => i.code === 'ORPHAN_WORKTREE');
    assert.match(issue.message, /conflict resolutions/);
    assert.match(issue.message, /keeps it/);
  });
}

test('operation history lists newest first with titles, durations and advice for failures', async () => {
  const ops = createOps();
  const ok = ops.start('commit', 'a', async () => ({}), { action: 'commit', body: {} }); await ok.promise;
  const bad = ops.start('apply', 'b', async () => { throw Object.assign(new Error('npm run build exited 1'), { code: 'COMMAND_FAILED' }); }, { action: 'apply', body: { name: 'b' } }); await bad.promise;
  const h = ops.history();
  assert.deepEqual(h.map((o) => [o.kind, o.status]), [['apply', 'error'], ['commit', 'ok']]);
  assert.equal(h[0].title, 'Apply failed');
  assert.match(h[0].advice.safe, /previous deployment/);
  assert.match(h[0].advice.next, /failing step/);
  assert.equal(typeof h[0].durationMs, 'number');
  assert.equal(h[0].log, undefined, 'history rows carry no logs; op(id) has them');
  assert.equal(h[1].advice, null);
});

test('every failure answers: what happened, is it safe, what next — for every action and known code', () => {
  const actions = ['apply', 'rollback', 'update', 'finish update', 'abort', 'restore original', 'commit', 'setDep', 'migrate', 'add', 'check', 'repair', 'reapply all', 'trust', 'delete', 'cleanup', 'startup recovery'];
  const codes = [null, 'NEEDS_PERMISSION', 'COMMAND_TIMEOUT', 'COMMAND_FAILED', 'BUSY', 'PACKAGE_RENAMED', 'INCOMPATIBLE_MANIFEST', 'NPM_UNREACHABLE', 'NPM_PACKAGE_NOT_FOUND', 'NPM_VERSION_NOT_FOUND', 'ORIGIN_UNREACHABLE', 'GIT_REF_NOT_FOUND', 'UNSAFE_ARCHIVE', 'INVALID_STATE_CONFLICT', 'INVALID_STATE_DISABLED', 'NOT_UNLINKED', 'CONFIRMATION_MISMATCH', 'REGISTRY_CORRUPT', 'SOMETHING_UNKNOWN'];
  const vague = /^(failed|error|invalid|something went wrong)\.?$/i;
  for (const action of actions) {
    assert.match(failureTitle(action), /failed$/);
    for (const code of codes) {
      const a = adviceFor({ action, code });
      assert.ok(a.safe.length > 20 && a.next.length > 20, `${action}/${code}`);
      assert.ok(!vague.test(a.safe) && !vague.test(a.next));
    }
  }
  assert.match(adviceFor({ action: 'apply', code: null }).safe, /previous deployment/);
  assert.match(adviceFor({ action: 'update', code: 'ORIGIN_UNREACHABLE' }).safe, /unchanged/);
});

test('the operation log records which commit and snapshot an Apply produced', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const logFile = join(mkdtempSync(join(tmpdir(), 'lpm-oplog-')), 'ops.jsonl');
  const ops = createOps({ logFile });
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await edit('lpm-npm');
  const op = ops.start('apply', 'lpm-npm', (log) => w.mgr.apply({ name: 'lpm-npm' }, log), { action: 'apply', body: { name: 'lpm-npm' } });
  await op.promise;
  const line = JSON.parse(readFileSync(logFile, 'utf8').trim().split('\n').at(-1));
  assert.equal(line.action, 'apply');
  assert.equal(line.commit, reg().plugins['lpm-npm'].deployedSha);
  assert.equal(line.snapshot, `lpm-npm@${line.commit.slice(0, 12)}`);
  assert.equal(line.status, 'ok');
});

test('leftover trial-merge folders are reported, listed in the cleanup preview, and removed only on confirmation; an owned one is never touched', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  mkdirSync(join(w.env.workDir, 'stray'), { recursive: true });
  writeFileSync(join(w.env.workDir, 'stray', 'half.txt'), 'x');
  const owned = join(w.env.workDir, 'lpm-npm'); mkdirSync(owned, { recursive: true }); writeFileSync(join(owned, 'conflict.txt'), 'keep');
  const r = reg(); r.plugins['lpm-npm'].pending = { worktree: owned, branch: 'lpm-update', conflicts: ['conflict.txt'], target: '2' };
  (await import('../lib/registry.js')).saveRegistry(w.env.registryFile, r);

  const issues = (await w.mgr.state(null)).issues;
  assert.ok(issues.some((i) => i.code === 'ORPHAN_WORKTREE' && /stray/.test(i.message) && i.severity === 'info'));
  assert.ok(!issues.some((i) => /\.work\/lpm-npm/.test(i.message ?? '')), 'the one an update owns is not reported');

  const preview = await w.mgr.cleanup({}, w.log);
  const row = preview.snapshots.find((x) => x.kind === 'worktree');
  assert.deepEqual([row.name, preview.snapshots.length], ['stray', 1]);
  assert.ok(existsSync(join(w.env.workDir, 'stray')), 'a preview removes nothing');

  await w.mgr.cleanup({ execute: true }, w.log);
  assert.ok(!existsSync(join(w.env.workDir, 'stray')));
  assert.equal(readFileSync(join(owned, 'conflict.txt'), 'utf8'), 'keep', 'the pending update worktree is untouched');
  assert.equal((await w.mgr.cleanup({}, w.log)).snapshots.length, 0, 'idempotent');
});

test('the retention setting is validated, saved, shown as effective, and overridden by the environment variable', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  assert.deepEqual((await w.mgr.state(null)).effectiveSettings, { keepSnapshots: 3, keepFromEnv: false });
  assert.deepEqual(w.mgr.setSettings({ keepSnapshots: 5 }), { keepSnapshots: 5 });
  assert.equal(reg().settings.keepSnapshots, 5);
  assert.deepEqual((await w.mgr.state(null)).effectiveSettings, { keepSnapshots: 5, keepFromEnv: false });
  for (const bad of [0, 21, 2.5, 'x', null, undefined, -1]) assert.throws(() => w.mgr.setSettings({ keepSnapshots: bad }), (e) => e.status === 400 && /between 1 and 20/.test(e.message), String(bad));
  assert.equal(reg().settings.keepSnapshots, 5, 'rejected values change nothing');
  process.env.LPM_KEEP_SNAPSHOTS = '2';
  assert.deepEqual((await w.mgr.state(null)).effectiveSettings, { keepSnapshots: 2, keepFromEnv: true });
});

// ---------- Unlink and Delete never leave dsh broken ----------

const CORE = '@deepseek-ai/dsh-fake-core';
const corePath = () => join(w.nm, '@deepseek-ai', 'dsh-fake-core');
const coreLoads = () => existsSync(join(corePath(), 'package.json')) && existsSync(join(corePath(), 'lib/index.js'));
const profileLoads = () => existsSync(join(w.profileDir, 'node_modules', 'lpm-npm', 'package.json'));
const editRegistry = (change) => { const r = reg(); change(r); saveRegistry(w.env.registryFile, r); };
const coreOffline = async (fn) => {
  const tgz = join(w.fixtures, '@deepseek-ai__dsh-fake-core', '1.0.0.tgz');
  const before = { offline: process.env.npm_config_offline, cache: process.env.npm_config_cache };
  renameSync(tgz, `${tgz}.away`);
  process.env.npm_config_offline = 'true';
  process.env.npm_config_cache = join(w.base, 'npm-cache');
  try { return await fn(); } finally {
    for (const [k, v] of [['npm_config_offline', before.offline], ['npm_config_cache', before.cache]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    renameSync(`${tgz}.away`, tgz);
  }
};
async function applyCore() {
  await w.mgr.migrate({ name: CORE }, w.log);
  await w.mgr.apply({ name: CORE }, w.log);
}

for (const [what, damage] of [['missing', (b) => rmSync(b, { recursive: true })], ['empty', (b) => { rmSync(b, { recursive: true }); mkdirSync(b); }]]) {
  test(`Unlink of a built-in plugin offline with a ${what} backup keeps the current package in place`, async () => {
    await applyCore();
    damage(reg().plugins[CORE].core.backup);

    await coreOffline(() => assert.rejects(w.mgr.restore({ name: CORE }, w.log)));
    assert.ok(coreLoads(), 'dsh can still load the package');
    assert.equal(reg().plugins[CORE].applied, true);

    await w.mgr.restore({ name: CORE }, w.log);                 // back online
    assert.ok(coreLoads() && !lstatSync(corePath()).isSymbolicLink());
    assert.equal(reg().plugins[CORE].applied, false);
  });
}

test('Unlink of a built-in plugin with no backup and no recorded version refuses and keeps the current package', async () => {
  await applyCore();
  editRegistry((r) => { delete r.plugins[CORE].core.backup; delete r.plugins[CORE].core.originalVersion; });

  await assert.rejects(w.mgr.restore({ name: CORE }, w.log), /nothing was changed.*[Rr]einstall dsh/);
  assert.ok(coreLoads(), 'dsh can still load the package');
  assert.deepEqual(readdirSync(join(w.nm, '@deepseek-ai')).filter((x) => x.startsWith('.')), [], 'no staging folder left');
});

test('Delete refuses while dsh still uses a plugin the record calls not applied, and Unlink then works', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  editRegistry((r) => { r.plugins['lpm-npm'].applied = false; });

  await assert.rejects(w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log), (e) => e.code === 'NOT_UNLINKED' && /Unlink it first/.test(e.message));
  assert.ok(profileLoads() && existsSync(w.env.stableLink('lpm-npm')), 'nothing removed');
  assert.equal(reg().plugins['lpm-npm'].applied, true, 'the card now tells the truth');

  await w.mgr.restore({ name: 'lpm-npm' }, w.log);
  await w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log);
  assert.equal(w.env.profilePackageJson().dependencies['lpm-npm'], '^1.0.0');
});

test('Delete refuses when only node_modules still points at the deployment', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  const file = join(w.profileDir, 'package.json');
  writeFileSync(file, JSON.stringify({ name: 'dsh-profile-web', private: true, dependencies: { 'lpm-npm': '^1.0.0' } }));
  editRegistry((r) => { r.plugins['lpm-npm'].applied = false; });

  await assert.rejects(w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log), (e) => e.code === 'NOT_UNLINKED');
  assert.ok(profileLoads());
});

const rebuild = async () => { writeFileSync(w.env.registryFile, '{oops'); await w.mgr.repair(w.log); };

test('a registry rebuild records a live built-in override as applied, and Unlink restores the original from its backup', async () => {
  await applyCore();
  const { backup } = reg().plugins[CORE].core;
  await rebuild();

  const p = reg().plugins[CORE];
  assert.equal(p.applied, true);
  assert.equal(p.core.backup, backup);
  assert.equal(p.core.originalVersion, '1.0.0');
  assert.equal(p.deployedSha, g(repo(CORE), 'rev-parse', 'local'));

  await coreOffline(() => w.mgr.restore({ name: CORE }, w.log)); // the backup is enough: no download
  assert.ok(coreLoads() && !lstatSync(corePath()).isSymbolicLink());
  assert.match(readFileSync(join(corePath(), 'lib/index.js'), 'utf8'), /hand edit/);
  await w.mgr.deletePlugin({ name: CORE, confirmName: CORE }, w.log);
  assert.ok(coreLoads());
});

test('after a rebuild, the backup of the installed dsh version wins over an older one', async () => {
  const older = join(w.env.backupDir, '@deepseek-ai__dsh-fake-core@0.9.0');
  mkdirSync(older, { recursive: true });
  writeFileSync(join(older, 'package.json'), JSON.stringify({ name: CORE, version: '0.9.0' }));
  await applyCore();
  await rebuild();
  await w.mgr.apply({ name: CORE }, w.log);                    // applying again keeps the record
  assert.equal(reg().plugins[CORE].core.originalVersion, '1.0.0');
  await w.mgr.restore({ name: CORE }, w.log);
  assert.equal(JSON.parse(readFileSync(join(corePath(), 'package.json'), 'utf8')).version, '1.0.0');
});

test('a live built-in override that lost its registry entry is adopted as applied, and the notice says so', async () => {
  await applyCore();
  editRegistry((r) => { delete r.plugins[CORE]; });
  await w.mgr.repair(w.log);
  assert.equal(reg().plugins[CORE].applied, true);
  assert.match(reg().notices.find((x) => x.title === `${CORE} is tracked again`).message, /added it back \(applied/);
  await w.mgr.restore({ name: CORE }, w.log);
  assert.ok(coreLoads() && !lstatSync(corePath()).isSymbolicLink());
});

test('a live profile plugin survives a registry rebuild as applied, and Unlink then Delete leave dsh loadable', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  await rebuild();
  assert.equal(reg().plugins['lpm-npm'].applied, true);
  await w.mgr.restore({ name: 'lpm-npm' }, w.log);
  await w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log);
  assert.equal(w.env.profilePackageJson().dependencies['lpm-npm'], '^1.0.0'); // the repo records the real spec
});

test('Delete after a registry rebuild leaves a live built-in override in place', async () => {
  await applyCore();
  writeFileSync(w.env.registryFile, '{oops');
  await w.mgr.repair(w.log);

  await assert.rejects(w.mgr.deletePlugin({ name: CORE, confirmName: CORE }, w.log), (e) => e.code === 'NOT_UNLINKED');
  assert.ok(coreLoads(), 'no dangling link');
  assert.equal(reg().plugins[CORE].applied, true);
});

/** Another profile of this dsh home, and the manager a dsh started with it gets. */
function otherProfile() {
  const dir = join(w.dshHome, 'profiles', 'other');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"name":"other","dependencies":{}}');
  const env = createEnv({ dshHome: w.dshHome, profile: 'other', dsh: w.env.dsh });
  return { env, mgr: createManager(env), deps: () => env.profilePackageJson().dependencies };
}

test('Unlink in a profile that does not run your version is refused while another profile does, and installs nothing', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await edit('lpm-npm');
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  const other = otherProfile();
  await assert.rejects(other.mgr.restore({ name: 'lpm-npm' }, w.log), (e) => e.status === 409 && /profile web/.test(e.message));
  assert.deepEqual(other.deps(), {});
  assert.equal(reg().plugins['lpm-npm'].applied, true);
});

test('Delete is refused while another profile still runs your version, also after Unlink here', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await edit('lpm-npm');
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  const other = otherProfile();
  await other.mgr.apply({ name: 'lpm-npm' }, w.log);
  await w.mgr.restore({ name: 'lpm-npm' }, w.log);
  assert.equal(w.env.profilePackageJson().dependencies['lpm-npm'], '^1.0.0');
  await assert.rejects(w.mgr.deletePlugin({ name: 'lpm-npm', confirmName: 'lpm-npm' }, w.log), (e) => e.status === 409 && /profile other/.test(e.message));
  assert.ok(existsSync(repo('lpm-npm')));
  assert.ok(existsSync(join(other.env.profileDir, 'node_modules', 'lpm-npm', 'index.js')), 'the other profile still loads it');
});
