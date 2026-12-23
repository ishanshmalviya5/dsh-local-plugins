// Migrate and the link code never lose hand edits made to an installed plugin.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, makeGitOrigin, makeTarball, writePkg, g } from './helpers.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => { w.cleanup(); });

const NAME = 'lpm-git';
const installed = () => join(w.profileDir, 'node_modules', NAME);
const repo = (rel) => join(w.env.repoDir(NAME), rel);
const live = (rel) => join(realpathSync(w.env.stableLink(NAME)), rel);
const text = (p) => readFileSync(p, 'utf8');

/**
 * A plugin installed in the profile whose origin is a git repository. The published
 * package differs from git the way real ones do: no tests, a rewritten package.json.
 */
function installGitPlugin({ spec = '^1.0.0', build } = {}) {
  const origin = makeGitOrigin(w.base, NAME, { build: '' });
  const pkg = { name: NAME, version: '1.0.0', type: 'module', main: 'index.js', repository: origin.url };
  writePkg(origin.work, { 'package.json': { name: NAME, version: '1.0.0', type: 'module', main: 'index.js', ...(build ? { scripts: { build } } : {}) }, 'extra.js': 'export const e = 1;\n', 'test/a.test.js': '// source only\n' });
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-qm', 'source');
  g(origin.work, 'tag', 'v1.0.0');
  g(origin.work, 'push', '-q', '--tags', 'origin', 'main');
  const files = { 'index.js': 'export const line = "one";\n', 'extra.js': 'export const e = 1;\n' };
  makeTarball(w.fixtures, NAME, '1.0.0', { ...files, 'package.json': pkg });
  writePkg(installed(), { ...files, 'package.json': pkg });
  const profile = JSON.parse(text(join(w.profileDir, 'package.json')));
  profile.dependencies[NAME] = spec;
  writeFileSync(join(w.profileDir, 'package.json'), JSON.stringify(profile));
  return origin;
}

test('a hand-edited git-origin plugin keeps its edits after Migrate and Apply', async () => {
  installGitPlugin();
  writeFileSync(join(installed(), 'index.js'), 'export const line = "mine";\n');
  writeFileSync(join(installed(), 'added.js'), 'export const added = true;\n');
  rmSync(join(installed(), 'extra.js'));

  await w.mgr.migrate({ name: NAME }, w.log);
  assert.equal(g(w.env.repoDir(NAME), 'status', '--porcelain'), '', 'the edits are committed by Migrate');
  await w.mgr.apply({ name: NAME }, w.log);

  assert.match(text(live('index.js')), /mine/);
  assert.match(text(live('added.js')), /added/);
  assert.ok(!existsSync(live('extra.js')), 'a file deleted by hand stays deleted');
  assert.ok(existsSync(repo('test/a.test.js')), 'source files the package does not ship are kept');
});

test('an unedited git-origin plugin records no edits, though the package differs from git', async () => {
  installGitPlugin();
  await w.mgr.migrate({ name: NAME }, w.log);
  assert.equal(g(w.env.repoDir(NAME), 'rev-parse', 'local'), g(w.env.repoDir(NAME), 'rev-parse', 'upstream'));
});

test('with no published copy to compare against, the edits are still kept', async () => {
  const origin = installGitPlugin({ spec: 'file:lpm-git-1.0.0.tgz' });
  writeFileSync(join(installed(), 'package.json'), JSON.stringify({ name: NAME, version: '1.0.0', type: 'module', main: 'index.js', repository: origin.url }));
  writeFileSync(join(installed(), 'index.js'), 'export const line = "mine";\n');
  await w.mgr.migrate({ name: NAME, origin: 'git' }, w.log);
  assert.match(text(repo('index.js')), /mine/);
  assert.ok(existsSync(repo('test/a.test.js')), 'nothing is deleted without a copy that proves it was removed by hand');
});

const backups = () => (existsSync(w.env.backupDir) ? readdirSync(w.env.backupDir) : []).map((n) => join(w.env.backupDir, n));
const keptCopyWith = (pattern) => backups().some((dir) => existsSync(join(dir, 'index.js')) && pattern.test(text(join(dir, 'index.js'))));

test('edits made to the installed folder after Migrate are kept when Apply replaces it', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  writeFileSync(join(w.profileDir, 'node_modules', 'lpm-npm', 'index.js'), 'export const line = "late";\n');
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  assert.ok(keptCopyWith(/late/));
});

test('a real folder put back by a reinstall is kept, with its edits, by Reapply all and Unlink', async () => {
  const at = join(w.profileDir, 'node_modules', 'lpm-npm');
  const reinstall = (line) => { // the release is installed over the link again
    const pj = join(w.profileDir, 'package.json');
    const profile = JSON.parse(text(pj));
    profile.dependencies['lpm-npm'] = '^1.0.0';
    writeFileSync(pj, JSON.stringify(profile));
    rmSync(at, { recursive: true, force: true });
    writePkg(at, { 'package.json': { name: 'lpm-npm', version: '1.0.0' }, 'index.js': `export const line = "${line}";\n` });
  };
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);

  reinstall('first');
  await w.mgr.reapplyAll(w.log);
  assert.ok(keptCopyWith(/first/), 'Reapply all');
  reinstall('second');
  await w.mgr.restore({ name: 'lpm-npm' }, w.log);
  assert.ok(keptCopyWith(/second/), 'Unlink');
  assert.ok(keptCopyWith(/first/), 'an earlier copy of the same version is not overwritten');
});

test('an earlier backup of a built-in package is not overwritten by the next one', async () => {
  const CORE = '@deepseek-ai/dsh-fake-core';
  const at = join(w.nm, '@deepseek-ai', 'dsh-fake-core');
  await w.mgr.migrate({ name: CORE }, w.log);
  await w.mgr.apply({ name: CORE }, w.log);
  rmSync(at); // dsh reinstalled: the link is a real folder again
  writePkg(at, { 'package.json': { name: CORE, version: '1.0.0' }, 'lib/index.js': 'export const v = 1;\n' });
  await w.mgr.reapplyAll(w.log);
  assert.ok(backups().some((dir) => /hand edit/.test(text(join(dir, 'lib/index.js')))));
});

/** An origin with a `dev` branch ahead of the v1.0.0 release, installed from git at `ref`. */
function installGitRef(ref) {
  const origin = installGitPlugin();
  g(origin.work, 'checkout', '-q', '-b', 'dev');
  writeFileSync(join(origin.work, 'dev.js'), 'export const dev = true;\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-qm', 'dev');
  g(origin.work, 'push', '-q', 'origin', 'dev');
  const profile = JSON.parse(text(join(w.profileDir, 'package.json')));
  profile.dependencies[NAME] = `git+${origin.url}#${ref}`;
  writeFileSync(join(w.profileDir, 'package.json'), JSON.stringify(profile));
  return origin;
}
const tracked = () => JSON.parse(text(w.env.registryFile)).plugins[NAME];

test('a git install spec ending in #ref is migrated from git at that ref', async () => {
  const origin = installGitRef('dev');
  await w.mgr.migrate({ name: NAME }, w.log);
  assert.equal(tracked().source.type, 'git');
  assert.equal(tracked().source.pin.ref, 'dev');
  assert.equal(tracked().originalSpec, `git+${origin.url}#dev`);
  assert.ok(existsSync(repo('dev.js')));
});

for (const [why, ref] of [['names nothing', 'no-such-ref'], ['is not a tag, branch or commit', 'semver:^1.0.0']]) {
  test(`Migrate refuses a #ref that ${why}, and does not switch to npm`, async () => {
    installGitRef(ref);
    await assert.rejects(w.mgr.migrate({ name: NAME }, w.log), /Nothing was changed/);
    assert.ok(!existsSync(w.env.repoDir(NAME)));
  });
}

test('Migrate refuses, rather than using npm, when the repository of a #ref spec cannot be reached', async () => {
  const origin = installGitRef('dev');
  rmSync(origin.bare, { recursive: true, force: true });
  await assert.rejects(w.mgr.migrate({ name: NAME }, w.log), /Could not reach.*Nothing was changed/);
  assert.ok(!existsSync(w.env.repoDir(NAME)));
});

test('Migrate names the hand-edited files that Apply\'s build may overwrite', async () => {
  const origin = installGitPlugin({ build: 'node -e 0' });
  const pkg = { name: NAME, version: '1.0.0', type: 'module', main: 'index.js', repository: origin.url, scripts: { build: 'node -e 0' } };
  makeTarball(w.fixtures, NAME, '1.0.0', { 'package.json': pkg, 'index.js': 'export const line = "one";\n', 'extra.js': 'export const e = 1;\n' });
  writePkg(installed(), { 'package.json': pkg, 'index.js': 'export const line = "mine";\n' });
  await w.mgr.migrate({ name: NAME }, w.log);
  const [notice] = (await w.mgr.state(null)).notices.filter((n) => n.plugin === NAME);
  assert.match(notice?.message ?? '', /build.*overwrite.*index\.js/s);
  assert.ok(w.logs.some((l) => /^warning:.*index\.js/.test(l)));
});

test('Migrate does not warn about a build when there is no hand edit', async () => {
  const origin = installGitPlugin({ build: 'node -e 0' });
  const pkg = { name: NAME, version: '1.0.0', type: 'module', main: 'index.js', repository: origin.url, scripts: { build: 'node -e 0' } };
  makeTarball(w.fixtures, NAME, '1.0.0', { 'package.json': pkg, 'index.js': 'export const line = "one";\n' });
  writePkg(installed(), { 'package.json': pkg, 'index.js': 'export const line = "one";\n' });
  rmSync(join(installed(), 'extra.js'));
  await w.mgr.migrate({ name: NAME }, w.log);
  assert.deepEqual((await w.mgr.state(null)).notices.filter((n) => n.plugin === NAME), []);
});
