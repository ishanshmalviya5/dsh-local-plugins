// After a dsh upgrade every plugin is returned to stock, keeping repos and commits (#29, #44, ADR 0003).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { g, makeGitOrigin, makeTarball, makeWorld, writePkg } from './helpers.js';
import { loadRegistry, saveRegistry } from '../lib/registry.js';
import { createEnv } from '../lib/env.js';
import { createManager } from '../lib/actions.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => w.cleanup());
const reg = () => loadRegistry(w.env.registryFile);
const repo = (name) => w.env.repoDir(name);
const spec = (name) => JSON.parse(w.read(join(w.profileDir, 'package.json'))).dependencies?.[name];
const head = (name) => g(repo(name), 'rev-parse', 'local');
/** The manager the first start on another dsh version gets. */
const on = (version) => createManager(createEnv({ dshHome: w.dshHome, profile: 'web', dsh: { ...w.env.dsh, version } }));

async function applyEdit(name, file = 'mine.js') {
  writeFileSync(join(repo(name), file), 'export const mine = 1;\n');
  await w.mgr.commit({ name, message: 'mine' }, w.log);
  await w.mgr.apply({ name }, w.log);
}
async function appliedNpm() {
  await w.mgr.startup(w.log); // records the dsh version
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await applyEdit('lpm-npm');
}

test('the first start on a new dsh returns a third-party plugin to its stock latest release and keeps the commits', async () => {
  await appliedNpm();
  writeFileSync(join(repo('lpm-npm'), 'draft.js'), 'half done\n');
  const before = { head: head('lpm-npm'), running: reg().plugins['lpm-npm'].deployedSha };
  makeTarball(w.fixtures, 'lpm-npm', '1.1.0', { 'index.js': 'export const line = "two";\n' });

  const mgr = on('1.1.0');
  const started = await mgr.startup(w.log);

  assert.match(spec('lpm-npm'), /1\.1\.0\.tgz$/, 'the latest release, from the fixture that stands in for npm');
  const p = reg().plugins['lpm-npm'];
  assert.equal(p.applied, false);
  assert.equal(p.deployedSha, before.running, 'the Running version is still recorded');
  assert.equal(head('lpm-npm'), before.head);
  assert.equal(w.read(join(repo('lpm-npm'), 'draft.js')), 'half done\n');
  assert.equal(started.upgrade, null);
  const state = await mgr.state(null);
  assert.ok(state.restartNeeded);
  assert.match(state.notices.map((n) => `${n.title} ${n.message}`).join(), /1\.0\.0 → 1\.1\.0.*lpm-npm/s);

  rmSync(join(repo('lpm-npm'), 'draft.js'));
  await mgr.apply({ name: 'lpm-npm' }, w.log);
  await on('1.1.0').startup(w.log);
  assert.match(spec('lpm-npm'), /^link:/, 'a later start on the same dsh leaves your version alone');
});

test('a git plugin goes to the newest release tag of its origin', async () => {
  await w.mgr.startup(w.log);
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  await w.mgr.setTrust({ name: 'lpm-git', trust: true }, w.log);
  await applyEdit('lpm-git');
  for (const tag of ['v1.1.0', 'v1.2.0-rc.1']) {
    g(origin.work, 'tag', tag);
    g(origin.work, 'push', '-q', 'origin', tag);
  }
  await on('1.1.0').startup(w.log);
  assert.equal(spec('lpm-git'), `git+${origin.url}#v1.1.0`);
});

test('a plugin that cannot be returned to stock is named, and tried again at the next start', async () => {
  await appliedNpm();
  const bin = w.read(w.env.dsh.bin);
  writeFileSync(w.env.dsh.bin, 'console.error("pnpm is offline"); process.exit(1);\n');
  const mgr = on('1.1.0');
  await mgr.startup(w.log);
  const state = await mgr.state(null);
  assert.deepEqual(state.problems.filter((x) => x.kind === 'reset').map((x) => x.plugin), ['lpm-npm']);
  assert.match(spec('lpm-npm'), /^link:/);

  writeFileSync(w.env.dsh.bin, bin);
  await on('1.1.0').startup(w.log);
  assert.doesNotMatch(spec('lpm-npm'), /^link:/);
  assert.equal(reg().plugins['lpm-npm'].needsReset, undefined);
});

test('an upgrade leaves a Local Plugins that is linked but never applied where it is', async () => {
  const SELF = 'dsh-local-plugins';
  const selfDir = fileURLToPath(new URL('..', import.meta.url));
  const start = (version) => createManager(createEnv({ dshHome: w.dshHome, profile: 'web', dsh: { ...w.env.dsh, version } }), { selfDir }).startup(w.log);
  const pj = join(w.profileDir, 'package.json');
  const link = `link:${w.env.stableLink(SELF)}`;
  writeFileSync(pj, JSON.stringify({ name: 'p', dependencies: { [SELF]: link } }));
  await start('1.0.0');
  await start('1.1.0');
  assert.equal(spec(SELF), link);
});

const CORE = '@deepseek-ai/dsh-fake-core';
const corePath = () => join(w.nm, '@deepseek-ai', 'dsh-fake-core');
async function appliedCore() {
  await w.mgr.startup(w.log);
  await w.mgr.migrate({ name: CORE }, w.log);
  await applyEdit(CORE, 'lib/mine.js');
}
/** The upgraded dsh: it depends on `version` of the built-in package. */
function shipCore(version) {
  makeTarball(w.fixtures, CORE, version, { 'package.json': { name: CORE, version }, 'lib/index.js': `export const v = "${version}";\n` });
  writePkg(w.dshRoot, { 'package.json': { name: '@deepseek-ai/dsh', version, dependencies: { [CORE]: version } } });
}
const stock = () => {
  assert.ok(!lstatSync(corePath()).isSymbolicLink());
  return JSON.parse(w.read(join(corePath(), 'package.json'))).version;
};

for (const [how, upgradeFolder] of [
  ['the new dsh brought its own folder', () => { rmSync(corePath()); writePkg(corePath(), { 'package.json': { name: CORE, version: '1.1.0' }, 'lib/index.js': 'new\n' }); }],
  ['our link is still in the upgraded dsh', () => {}],
]) {
  test(`a built-in plugin returns to the one shipped with the new dsh when ${how}`, async () => {
    await appliedCore();
    const mine = head(CORE);
    shipCore('1.1.0');
    upgradeFolder();
    const mgr = on('1.1.0');
    await mgr.startup(w.log);
    assert.equal(stock(), '1.1.0', 'not the backup of the old dsh');
    assert.equal(head(CORE), mine);
    assert.equal(reg().plugins[CORE].applied, false);
    assert.equal((await mgr.state(null)).plugins[0].status.id === 'LINK_LOST', false);
  });
}

/** What 0.3.x left: applied, no profile recorded, and the profile no longer linking it. */
async function unlinkedOldEntry(profileDependencies) {
  await appliedNpm();
  const r = reg();
  delete r.plugins['lpm-npm'].profile;
  saveRegistry(w.env.registryFile, r);
  writeFileSync(join(w.profileDir, 'package.json'), JSON.stringify({ name: 'p', dependencies: profileDependencies }));
  rmSync(join(w.profileDir, 'node_modules', 'lpm-npm'), { recursive: true, force: true });
}

for (const [how, deps] of [['the profile has the release again', { 'lpm-npm': '^1.0.0' }], ['the profile no longer lists it', {}]]) {
  test(`a 0.3.x entry without a profile is offered Reapply after a dsh upgrade when ${how}`, async () => {
    await unlinkedOldEntry(deps);
    await on('1.1.0').startup(w.log);
    const p = reg().plugins['lpm-npm'];
    assert.equal(p.needsReset, undefined);
    assert.equal(p.applied, false);
    assert.equal(p.reapply?.status, 'pending');
    assert.equal(Boolean(spec('lpm-npm')), 'lpm-npm' in deps, 'nothing you removed is installed again');
  });
}

test('a plugin installed from a release tarball address returns to the stock npm release', async () => {
  await w.mgr.startup(w.log);
  const url = 'https://127.0.0.1:1/releases/lpm-npm-1.0.0.tgz';
  writeFileSync(join(w.profileDir, 'package.json'), JSON.stringify({ name: 'p', dependencies: { 'lpm-npm': url } }));
  await w.mgr.migrate({ name: 'lpm-npm' }, w.log);
  await applyEdit('lpm-npm');
  makeTarball(w.fixtures, 'lpm-npm', '1.1.0', { 'index.js': 'export const line = "two";\n' });
  await on('1.1.0').startup(w.log);
  assert.match(spec('lpm-npm'), /1\.1\.0\.tgz$/);
  assert.equal(reg().plugins['lpm-npm'].needsReset, undefined);
});
