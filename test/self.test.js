// Local Plugins manages itself (#27, #43, #28): listed by default, applies its own
// changes, and can be deleted entirely.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeWorld, writePkg } from './helpers.js';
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
