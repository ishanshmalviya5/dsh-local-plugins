// Local Plugins manages itself (#27, #43, #28): listed by default, applies its own
// changes, and can be deleted entirely.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { g, makeTarball, makeWorld, writePkg } from './helpers.js';
import { createManager } from '../lib/actions.js';

const SELF = 'dsh-local-plugins';
const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

/** A world whose dsh has Local Plugins installed from npm, started once. */
async function freshInstall(t) {
  const w = makeWorld();
  t.after(w.cleanup);
  const pj = join(w.profileDir, 'package.json');
  const pkg = JSON.parse(w.read(pj));
  writePkg(w.profileDir, { 'package.json': { ...pkg, dependencies: { ...pkg.dependencies, [SELF]: '^0.3.1' } } });
  writePkg(join(w.profileDir, 'node_modules', SELF), { 'package.json': { name: SELF, version: '0.3.1' } });
  const mgr = createManager(w.env, { selfDir: PACKAGE });
  await mgr.startup(w.log);
  const spec = () => JSON.parse(w.read(pj)).dependencies?.[SELF];
  const card = async (name = SELF) => (await mgr.state(null, { fresh: true })).plugins.find((p) => p.name === name);
  return { ...w, mgr, spec, card };
}

test('a fresh install lists Local Plugins with no changes and no Unlink', async (t) => {
  const w = await freshInstall(t);
  const p = await w.card();
  assert.equal(p.status.id, 'TRACKED');
  assert.equal(p.stats.changedVsOriginal, 0);
  assert.equal(p.untouched, true);
  assert.ok(!p.status.allowed.includes('restore'));
  assert.equal(w.spec(), '^0.3.1', 'dsh is not touched');
  await assert.rejects(w.mgr.restore({ name: SELF }, w.log), /cannot be unlinked, only deleted/);
  await w.mgr.startup(w.log);
  assert.equal((await w.mgr.state()).plugins.length, 1, 'a second start adds nothing');
});

const edit = (w, file, change) => {
  const path = join(w.env.repoDir(SELF), file);
  writeFileSync(path, change(w.read(path)));
};
const commitAndApply = async (w) => {
  await w.mgr.commit({ name: SELF }, w.log);
  return w.mgr.apply({ name: SELF }, w.log);
};

test('a change to Local Plugins is committed and applied like any other', async (t) => {
  const w = await freshInstall(t);
  edit(w, 'lib/index.js', (s) => `${s}\n// mine\n`);
  const { deployedSha } = await commitAndApply(w);
  assert.equal(w.spec(), `link:${w.env.stableLink(SELF)}`);
  const p = await w.card();
  assert.equal(p.status.id, 'APPLIED');
  assert.equal(p.deployedSha, deployedSha);
});

test('an Apply that would break the manager is refused and the working one stays', async (t) => {
  const w = await freshInstall(t);
  edit(w, 'lib/index.js', (s) => `${s}\n// mine\n`);
  const { deployedSha } = await commitAndApply(w);
  const live = () => readlinkSync(w.env.stableLink(SELF));
  const before = live();
  // every one of these parses, so only running it shows the break
  const breaks = [
    ['lib/index.js', (s) => `${s}\nmissing();\n`],
    ['lib/index.js', (s) => s.replace('export function apply(ctx, config = {}) {', '$&\n  missing();')],
    ['lib/actions.js', (s) => s.replace('async function state(ops, { fresh = false } = {}) {', '$&\n    missing();')],
    ['client/client.js', (s) => `${s}\nmissing();\n`],
  ];
  for (const [file, change] of breaks) {
    const good = w.read(join(w.env.repoDir(SELF), file));
    edit(w, file, change);
    await assert.rejects(commitAndApply(w), /would leave you without a working Local Plugins/, file);
    assert.equal(live(), before);
    edit(w, file, () => good);
    await w.mgr.commit({ name: SELF }, w.log);
  }
  assert.equal((await w.card()).deployedSha, deployedSha);
});

test('deleting Local Plugins returns every plugin to stock and keeps every repo in the trash', async (t) => {
  const w = await freshInstall(t);
  await w.mgr.migrate({ name: 'lpm-npm' }, w.log);
  writeFileSync(join(w.env.repoDir('lpm-npm'), 'mine.js'), 'export const mine = 1;\n');
  await w.mgr.commit({ name: 'lpm-npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  await w.mgr.migrate({ name: '@deepseek-ai/dsh-fake-core' }, w.log);
  await w.mgr.apply({ name: '@deepseek-ai/dsh-fake-core' }, w.log);
  edit(w, 'lib/index.js', (s) => `${s}\n// mine\n`);
  await commitAndApply(w);
  const names = ['lpm-npm', '@deepseek-ai/dsh-fake-core', SELF];
  const heads = Object.fromEntries(names.map((n) => [n, g(w.env.repoDir(n), 'rev-parse', 'local')]));

  await assert.rejects(w.mgr.deletePlugin({ name: SELF, confirmName: 'no' }, w.log), /type the plugin name/);
  const { trash } = await w.mgr.deletePlugin({ name: SELF, confirmName: SELF }, w.log);

  const deps = JSON.parse(w.read(join(w.profileDir, 'package.json'))).dependencies;
  assert.equal(deps['lpm-npm'], '^1.0.0');
  assert.equal(deps[SELF], undefined, 'Local Plugins is out of dsh');
  assert.ok(!lstatSync(join(w.nm, '@deepseek-ai', 'dsh-fake-core')).isSymbolicLink());
  for (const n of names) {
    assert.ok(!existsSync(w.env.repoDir(n)), n);
    assert.equal(g(join(trash, n.replace('/', '__')), 'rev-parse', 'local'), heads[n], n);
  }
  const state = await w.mgr.state();
  assert.deepEqual(state.plugins, []);
  assert.ok(state.restartNeeded);
  assert.ok(state.notices.some((n) => n.message.includes(trash)));
});

test('Local Plugins is not deleted while another plugin cannot be returned to stock', async (t) => {
  const w = await freshInstall(t);
  await w.mgr.migrate({ name: 'lpm-npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  writeFileSync(join(w.dshRoot, 'lib', 'bin.js'), 'process.exit(1);\n'); // `dsh plugin` fails
  await assert.rejects(w.mgr.deletePlugin({ name: SELF, confirmName: SELF }, w.log), /Nothing was moved to the trash/);
  assert.ok(existsSync(w.env.repoDir('lpm-npm')) && existsSync(w.env.repoDir(SELF)));
  assert.equal((await w.mgr.state()).plugins.length, 2);
});

/** lpm-npm tracked as applied in profile `work`, which depends on it when `uses`. */
async function appliedElsewhere(t, { uses }) {
  const w = await freshInstall(t);
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const reg = JSON.parse(w.read(w.env.registryFile));
  Object.assign(reg.plugins['lpm-npm'], { applied: true, profile: 'work' });
  writeFileSync(w.env.registryFile, JSON.stringify(reg));
  const dependencies = uses ? { 'lpm-npm': `link:${w.env.stableLink('lpm-npm')}` } : {};
  writePkg(join(w.dshHome, 'profiles', 'work'), { 'package.json': { name: 'work', dependencies } });
  const here = () => w.read(join(w.profileDir, 'package.json'));
  return { ...w, here };
}

test('Delete is refused, changing nothing, while another profile runs a tracked version', async (t) => {
  const w = await appliedElsewhere(t, { uses: true });
  const before = w.here();
  await assert.rejects(w.mgr.deletePlugin({ name: SELF, confirmName: SELF }, w.log), /lpm-npm \(profile work\)/);
  assert.equal(w.here(), before);
  assert.ok(existsSync(w.env.repoDir('lpm-npm')) && existsSync(w.env.repoDir(SELF)));
});

test('Delete never installs a plugin applied in another profile into this one', async (t) => {
  const w = await appliedElsewhere(t, { uses: false });
  const others = () => { const { [SELF]: _, ...rest } = JSON.parse(w.here()).dependencies; return rest; };
  const before = others();
  await w.mgr.deletePlugin({ name: SELF, confirmName: SELF }, w.log);
  assert.deepEqual(others(), before);
  assert.ok(!existsSync(w.env.repoDir('lpm-npm')), 'its repo went to the trash');
});

/** `dsh plugin add dsh-local-plugins@<version>`: the profile now holds that release. */
function install(w, version, spec = `^${version}`) {
  const pj = join(w.profileDir, 'package.json');
  const pkg = JSON.parse(w.read(pj));
  writePkg(w.profileDir, { 'package.json': { ...pkg, dependencies: { ...pkg.dependencies, [SELF]: spec } } });
  const at = join(w.profileDir, 'node_modules', SELF);
  rmSync(at, { recursive: true, force: true });
  writePkg(at, { 'package.json': { name: SELF, version, files: ['lib'] }, 'lib/new.js': `export const v = '${version}';\n` });
}
const restart = async (w) => {
  w.mgr.cleanExit();
  const mgr = createManager(w.env, { selfDir: PACKAGE });
  await mgr.startup(w.log);
  return mgr;
};
const versionOn = (w, branch) => JSON.parse(g(w.env.repoDir(SELF), 'show', `${branch}:package.json`)).version;

test('a release installed with `dsh plugin add` becomes the repo upstream; with no changes of yours, local too (#55)', async (t) => {
  const w = await freshInstall(t);
  install(w, '9.0.0');
  await restart(w);
  assert.equal(versionOn(w, 'upstream'), '9.0.0');
  assert.equal(versionOn(w, 'local'), '9.0.0');
  const p = await w.card();
  assert.equal(p.upstreamVersion, '9.0.0');
  assert.equal(p.untouched, true);
  assert.equal(p.status.id, 'TRACKED');
});

for (const [how, spec] of [['a new spec', '^9.0.0'], ['the same range', '^0.3.1']]) {
  test(`with your changes, a release installed under ${how} is offered to Update and is never switched back (#55)`, async (t) => {
    const w = await freshInstall(t);
    writeFileSync(join(w.env.repoDir(SELF), 'mine.js'), 'export const mine = 1;\n');
    await commitAndApply(w);
    const mine = g(w.env.repoDir(SELF), 'rev-parse', 'local');
    install(w, '9.0.0', spec);
    for (const start of [1, 2]) {
      const mgr = await restart(w);
      assert.equal(w.spec(), spec, `start ${start}: your install stays`);
      assert.equal(versionOn(w, 'upstream'), '9.0.0');
      assert.equal(g(w.env.repoDir(SELF), 'rev-parse', 'local'), mine, 'your commits are not rewritten');
      const [p] = (await mgr.state(null, { fresh: true })).plugins;
      assert.equal(p.status.id, 'LINK_LOST');
      assert.equal(p.update.available, true);
    }
    const mgr = await restart(w);
    await mgr.reapplyAll(w.log);
    assert.equal(w.spec(), spec, 'Reapply all leaves it too');

    makeTarball(w.fixtures, SELF, '9.0.0', {}); // Update asks npm for the latest
    await mgr.update({ name: SELF }, w.log);
    assert.equal(versionOn(w, 'local'), '9.0.0');
    assert.ok(g(w.env.repoDir(SELF), 'show', 'local:mine.js'), 'with your changes');
  });
}
