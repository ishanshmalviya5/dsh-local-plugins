// Local Plugins manages itself (#27, #43, #28): listed by default, applies its own
// changes, and can be deleted entirely.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
