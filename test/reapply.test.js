// Reapply all switches Link lost plugins back to their Running version and nothing else (ADR 0002).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld, makeGitOrigin, makeTarball, writePkg, g } from './helpers.js';
import { loadRegistry } from '../lib/registry.js';
import { createEnv } from '../lib/env.js';
import { createManager } from '../lib/actions.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => w.cleanup());
const CORE = '@deepseek-ai/dsh-fake-core';
const reg = () => loadRegistry(w.env.registryFile);
const repo = (name) => w.env.repoDir(name);
const corePath = () => join(w.nm, '@deepseek-ai', 'dsh-fake-core');
const status = async (mgr, name) => (await mgr.state(null)).plugins.find((p) => p.name === name).status.id;

/** A dsh reinstall: the profile has the published plugin again. */
function reinstallProfile(name, spec) {
  const pj = join(w.profileDir, 'package.json');
  const profile = JSON.parse(readFileSync(pj, 'utf8'));
  profile.dependencies[name] = spec;
  writeFileSync(pj, JSON.stringify(profile));
  const at = join(w.profileDir, 'node_modules', name);
  rmSync(at, { recursive: true, force: true });
  writePkg(at, { 'package.json': { name, version: '1.0.0' }, 'index.js': 'export const line = "one";\n' });
}
/** A dsh reinstall: the built-in package is a real folder again. */
function reinstallCore() {
  rmSync(corePath(), { recursive: true, force: true });
  writePkg(corePath(), { 'package.json': { name: CORE, version: '1.0.0' }, 'lib/index.js': 'export const v = "stock";\n' });
}
const running = (name) => readFileSync(join(realpathSync(join(w.profileDir, 'node_modules', name)), 'index.js'), 'utf8');

async function applyVersion(name, file, text) {
  writeFileSync(join(repo(name), file), text);
  await w.mgr.commit({ name, message: text }, w.log);
  await w.mgr.apply({ name }, w.log);
  return g(repo(name), 'rev-parse', 'local');
}

async function appliedNpm() {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await applyVersion('lpm-npm', 'index.js', 'export const line = "A";\n');
}
async function appliedCore() {
  await w.mgr.migrate({ name: CORE }, w.log);
  await w.mgr.apply({ name: CORE }, w.log);
}

test('a rollback stays in effect, and nothing is committed', async () => {
  await appliedNpm();
  const a = reg().plugins['lpm-npm'].deployedSha;
  await applyVersion('lpm-npm', 'index.js', 'export const line = "B";\n');
  await w.mgr.apply({ name: 'lpm-npm', ref: a }, w.log);
  writeFileSync(join(repo('lpm-npm'), 'index.js'), 'export const line = "half done";\n');
  const head = g(repo('lpm-npm'), 'rev-parse', 'local');

  reinstallProfile('lpm-npm', '^1.0.0');
  await w.mgr.reapplyAll(w.log);

  assert.match(running('lpm-npm'), /"A"/);
  assert.equal(reg().plugins['lpm-npm'].deployedSha, a);
  assert.equal(g(repo('lpm-npm'), 'rev-parse', 'local'), head, 'no commit');
  assert.match(readFileSync(join(repo('lpm-npm'), 'index.js'), 'utf8'), /half done/);
});

async function appliedGitWithNewRelease() {
  const origin = makeGitOrigin(w.base, 'lpm-git');
  await w.mgr.addNew({ input: origin.url }, w.log);
  await w.mgr.setTrust({ name: 'lpm-git', trust: true }, w.log);
  await applyVersion('lpm-git', 'mine.js', 'export const mine = 1;\n');
  writeFileSync(join(origin.work, 'mine.js'), 'export const mine = "theirs";\n');
  g(origin.work, 'add', '-A');
  g(origin.work, 'commit', '-q', '-m', 'new release');
  g(origin.work, 'push', '-q', 'origin', 'main');
  return origin;
}
const branches = (name) => [g(repo(name), 'rev-parse', 'local'), g(repo(name), 'rev-parse', 'upstream')];

test('a newer release is neither merged nor able to leave the plugin off with a conflict', async () => {
  await appliedGitWithNewRelease();
  const before = branches('lpm-git');
  reinstallProfile('lpm-git', 'x');
  await w.mgr.reapplyAll(w.log);
  assert.equal(await status(w.mgr, 'lpm-git'), 'APPLIED');
  assert.deepEqual(branches('lpm-git'), before);
});

test('an unreachable origin does not matter', async () => {
  const origin = await appliedGitWithNewRelease();
  rmSync(origin.bare, { recursive: true, force: true });
  reinstallProfile('lpm-git', 'x');
  await w.mgr.reapplyAll(w.log);
  assert.equal(await status(w.mgr, 'lpm-git'), 'APPLIED');
});

test('a plugin with an unfinished conflicted update gets its Running version back', async () => {
  await appliedGitWithNewRelease();
  await w.mgr.update({ name: 'lpm-git' }, w.log);
  const { pending, deployedSha } = reg().plugins['lpm-git'];
  assert.ok(pending, 'the update conflicts');
  reinstallProfile('lpm-git', 'x');
  await w.mgr.reapplyAll(w.log);
  assert.match(readFileSync(join(realpathSync(join(w.profileDir, 'node_modules', 'lpm-git')), 'mine.js'), 'utf8'), /mine = 1/);
  assert.equal(reg().plugins['lpm-git'].deployedSha, deployedSha);
  assert.deepEqual(reg().plugins['lpm-git'].pending, pending, 'the update is still waiting');
});

test('a plugin that fails stays Link lost, the banner stays and the result is a failure', async () => {
  await appliedNpm();
  await appliedCore();
  reinstallProfile('lpm-npm', '^1.0.0');
  reinstallCore();
  w.mgr.boot();
  const bin = readFileSync(w.env.dsh.bin, 'utf8');
  writeFileSync(w.env.dsh.bin, 'console.error("pnpm is offline"); process.exit(1);\n');

  await assert.rejects(w.mgr.reapplyAll(w.log), (err) => {
    assert.match(err.message, /lpm-npm: ERROR .+/);
    assert.match(err.message, /dsh-fake-core: re-applied/);
    return true;
  });
  assert.equal(reg().upgrade.lost, 1);
  assert.equal(await status(w.mgr, 'lpm-npm'), 'REAPPLY_REQUIRED');
  assert.equal(await status(w.mgr, CORE), 'APPLIED');
  assert.ok(reg().plugins['lpm-npm'].lastError);

  writeFileSync(w.env.dsh.bin, bin);
  await w.mgr.reapplyAll(w.log);
  assert.equal(reg().upgrade, null);
  assert.equal(await status(w.mgr, 'lpm-npm'), 'APPLIED');
});

test('after a dsh version change built-ins are left stock and this is said, also the next time', async () => {
  await appliedNpm();
  await appliedCore();
  reinstallProfile('lpm-npm', '^1.0.0');
  reinstallCore();
  const mgr = createManager(createEnv({ dshHome: w.dshHome, profile: 'web', dsh: { ...w.env.dsh, version: '1.1.0' } }));

  for (const round of [1, 2]) {
    mgr.boot();
    const { notes } = await mgr.reapplyAll(w.log);
    assert.match(notes.join('\n'), /dsh-fake-core: left stock .*1\.0\.0.*1\.1\.0/, `round ${round}`);
    assert.ok(!lstatSync(corePath()).isSymbolicLink(), `round ${round}: the stock package is untouched`);
    assert.equal(reg().upgrade, null);
    assert.equal(await status(mgr, CORE), 'LINK_LOST');
    assert.equal(await status(mgr, 'lpm-npm'), 'APPLIED');
  }

  await mgr.apply({ name: CORE }, w.log); // your own decision
  reinstallCore();
  mgr.boot();
  await mgr.reapplyAll(w.log);
  assert.ok(lstatSync(corePath()).isSymbolicLink(), 'a same-version reinstall restores it again');
});

test('the first start after a reinstall of the same dsh switches Running versions back on by itself (#45)', async () => {
  await appliedNpm();
  await appliedCore();
  reinstallProfile('lpm-npm', '^1.0.0');
  reinstallCore();
  const mgr = createManager(w.env);
  const { upgrade } = await mgr.startup(w.log);
  assert.equal(upgrade, null);
  assert.match(running('lpm-npm'), /"A"/);
  assert.ok(lstatSync(corePath()).isSymbolicLink());
  const state = await mgr.state(null);
  assert.ok(state.restartNeeded);
  assert.match(state.notices.map((n) => n.title).join(), /switched back on/);
});

test('a newer Local Plugins you installed yourself is not switched back to your old version', async () => {
  const SELF = 'dsh-local-plugins';
  reinstallProfile(SELF, '^0.3.1');
  const installed = (version) => writePkg(join(w.profileDir, 'node_modules', SELF), { 'package.json': { name: SELF, version } });
  installed('0.3.1');
  const selfDir = fileURLToPath(new URL('..', import.meta.url));
  const mgr = createManager(w.env, { selfDir });
  await mgr.startup(w.log);
  writeFileSync(join(repo(SELF), 'mine.js'), 'export const mine = 1;\n');
  await mgr.commit({ name: SELF }, w.log);
  await mgr.apply({ name: SELF }, w.log);
  reinstallProfile(SELF, '^9.0.0');
  installed('9.0.0');
  await createManager(w.env, { selfDir }).startup(w.log);
  assert.equal(JSON.parse(readFileSync(join(w.profileDir, 'package.json'), 'utf8')).dependencies[SELF], '^9.0.0');
});

for (const [what, change] of [
  ['removed with `dsh plugin remove`', () => {
    writePkg(w.profileDir, { 'package.json': { dependencies: {} } });
    rmSync(join(w.profileDir, 'node_modules', 'lpm-npm'), { recursive: true, force: true });
  }],
  ['replaced by another version by hand', () => {
    reinstallProfile('lpm-npm', '2.0.0');
    writePkg(join(w.profileDir, 'node_modules', 'lpm-npm'), { 'package.json': { name: 'lpm-npm', version: '2.0.0' } });
  }],
  ['moved to a newer release within the same range', () => {
    reinstallProfile('lpm-npm', '^1.0.0');
    writePkg(join(w.profileDir, 'node_modules', 'lpm-npm'), { 'package.json': { name: 'lpm-npm', version: '1.2.0' } });
  }],
]) {
  test(`the next start leaves a plugin ${what} alone, shown as Link lost`, async () => {
    await appliedNpm();
    await appliedCore();
    change();
    reinstallCore();
    const profile = readFileSync(join(w.profileDir, 'package.json'), 'utf8');
    for (const start of [1, 2]) {
      const mgr = createManager(w.env);
      await mgr.startup(w.log);
      assert.equal(readFileSync(join(w.profileDir, 'package.json'), 'utf8'), profile, `start ${start}`);
      assert.equal(await status(mgr, 'lpm-npm'), 'LINK_LOST', `start ${start}`);
      assert.equal(await status(mgr, CORE), 'APPLIED', 'the reinstalled one is switched back on');
      mgr.cleanExit(); // the next start follows an ordinary restart, not a crash
    }
  });
}

test('after an Update, a reinstall that asks for the exact old version gets the Running version back (#52)', async () => {
  const pj = join(w.profileDir, 'package.json');
  writeFileSync(pj, readFileSync(pj, 'utf8').replace('"^1.0.0"', '"1.0.0"')); // an exact pin
  await w.mgr.startup(w.log);
  await appliedNpm();
  makeTarball(w.fixtures, 'lpm-npm', '1.1.0', { 'index.js': 'export const line = "one";\n', 'new.js': 'export const two = 2;\n' });
  await w.mgr.update({ name: 'lpm-npm' }, w.log);
  await w.mgr.apply({ name: 'lpm-npm' }, w.log);
  reinstallProfile('lpm-npm', '1.0.0');
  const mgr = createManager(w.env);
  await mgr.startup(w.log);
  assert.equal(await status(mgr, 'lpm-npm'), 'APPLIED');
  assert.match(running('lpm-npm'), /"A"/);
});
