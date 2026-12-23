// After a dsh upgrade, Reapply has an agent rebuild my changes on the stock latest release (#32, #46, #33).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { g, makeTarball, makeWorld } from './helpers.js';
import { loadRegistry } from '../lib/registry.js';
import { createEnv } from '../lib/env.js';
import { createManager } from '../lib/actions.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => w.cleanup());
const NAME = 'lpm-npm';
const SELF = 'dsh-local-plugins';
const reg = () => loadRegistry(w.env.registryFile);
const repo = (name = NAME) => w.env.repoDir(name);
/** The manager the first start on another dsh version gets. */
const on = (version, deps) => createManager(createEnv({ dshHome: w.dshHome, profile: 'web', dsh: { ...w.env.dsh, version } }), deps);

async function commitAndApply(name = NAME, subject = 'show line two') {
  writeFileSync(join(repo(name), 'mine.js'), 'export const mine = 1;\n');
  await w.mgr.commit({ name, message: subject }, w.log);
  await w.mgr.apply({ name }, w.log);
}
async function applied() {
  await w.mgr.startup(w.log);
  await w.mgr.migrate({ name: NAME, origin: 'npm' }, w.log);
  await commitAndApply();
}

test('the prompt names my commits, hand edits, captured features, the new dsh and the latest release', async () => {
  await w.mgr.startup(w.log);
  await w.mgr.migrate({ name: NAME, origin: 'npm' }, w.log);
  await w.mgr.recordWorkSession({ name: NAME, sessionId: 's1' });
  await commitAndApply();
  writeFileSync(join(repo(), 'byhand.js'), 'export const hand = 1;\n');
  makeTarball(w.fixtures, NAME, '1.1.0', { 'index.js': 'export const line = "new";\n' });
  const mgr = on('1.1.0');
  await mgr.startup(w.log);
  const running = reg().plugins[NAME].deployedSha;

  await mgr.prepareReapply({ name: NAME }, w.log);
  const { path, text } = mgr.reapplyDraft({ name: NAME });

  assert.equal(path, repo());
  assert.match(text, /dsh changed 1\.0\.0 → 1\.1\.0/);
  assert.match(text, /latest release is 1\.1\.0/);
  assert.match(text, new RegExp(`${running.slice(0, 12)} show line two`));
  assert.match(text, /uncommitted edits, saved for Reapply/, 'hand edits are committed so the agent sees them');
  assert.match(text, /Feature 1: show line two/);
  assert.match(text, /summary\.md/);
  assert.ok(text.length < 100_000);
  assert.equal(reg().plugins[NAME].applied, false, 'nothing is applied');

  // the git steps of the prompt leave a stock tree on `local` that Apply can run once committed
  const [, backup] = text.match(/git branch (lpm-backup\/pre-reapply-\S+) local/);
  g(repo(), 'branch', backup, 'local');
  g(repo(), 'merge', '-q', '--no-commit', '--no-ff', '-s', 'ours', 'upstream');
  g(repo(), 'read-tree', '-u', '--reset', 'upstream');
  writeFileSync(join(repo(), 'mine.js'), 'export const mine = 2;\n');
  g(repo(), 'add', '-A');
  g(repo(), 'commit', '-q', '-m', 'reapply');
  assert.equal(g(repo(), 'diff', '--name-only', 'upstream', 'local'), 'mine.js');
  g(repo(), 'merge-base', '--is-ancestor', 'upstream', 'local');
  await mgr.apply({ name: NAME }, w.log);
  assert.equal(reg().plugins[NAME].reapply, undefined, 'Apply ends the Reapply');
});

test('only a plugin I changed is offered Reapply', async () => {
  await w.mgr.startup(w.log);
  await w.mgr.migrate({ name: NAME, origin: 'npm' }, w.log);
  await w.mgr.apply({ name: NAME }, w.log);
  const mgr = on('1.1.0');
  await mgr.startup(w.log);
  assert.equal(reg().plugins[NAME].reapply, undefined);
  assert.throws(() => mgr.reapplyDraft({ name: NAME }), /nothing to Reapply/);
});

const ended = (reason) => ({ session: { id: 's' }, events: [{ type: 'turn/start', data: {} }, { type: 'turn/end', data: { turn: 1, reason } }] });

test('an agent that cannot run is named on the Attention card and Reapply stays available', async () => {
  await applied();
  let log = ended({ kind: 'error', error: { message: 'no model is available' } });
  const mgr = on('1.1.0', { readSession: async () => log });
  await mgr.startup(w.log);
  mgr.reapplyStarted({ name: NAME, sessionId: 's1' });
  let state = await mgr.state(null);
  const [problem] = state.problems.filter((x) => x.kind === 'reapply');
  assert.match(problem.text, /lpm-npm.*stays stock.*no model is available/s);
  assert.equal(state.plugins[0].reapply.status, 'failed');

  log = ended({ kind: 'completed' });
  mgr.reapplyStarted({ name: NAME, sessionId: 's2' });
  state = await mgr.state(null);
  assert.equal(state.plugins[0].reapply.status, 'done');
  assert.deepEqual(state.problems.filter((x) => x.kind === 'reapply'), []);
  assert.equal(state.plugins[0].applied, false);
});

test('a changed Local Plugins is claimed for an automatic Reapply exactly once; other plugins wait for me', async () => {
  const selfDir = fileURLToPath(new URL('..', import.meta.url));
  await applied();
  await on('1.0.0', { selfDir }).startup(w.log);
  writeFileSync(join(repo(SELF), 'mine.js'), 'export const mine = 1;\n');
  await w.mgr.commit({ name: SELF, message: 'my manager change' }, w.log);
  // as if applied: the fake world cannot run the self check
  const r = reg();
  Object.assign(r.plugins[SELF], { applied: true, profile: 'web', deployedSha: g(repo(SELF), 'rev-parse', 'local') });
  writeFileSync(w.env.registryFile, JSON.stringify(r));
  makeTarball(w.fixtures, SELF, r.plugins[SELF].upstreamVersion, {});

  const mgr = on('1.1.0', { selfDir });
  await mgr.startup(w.log);
  assert.equal(reg().plugins[SELF].reapply.auto, true);
  assert.equal(reg().plugins[NAME].reapply.auto, false);
  assert.deepEqual(mgr.claimReapply({ name: SELF }), { claimed: true });
  assert.deepEqual(mgr.claimReapply({ name: SELF }), { claimed: false }, 'a second tab does not start a second agent');
  assert.deepEqual(mgr.claimReapply({ name: NAME }), { claimed: false });

  mgr.reapplyFailed({ name: SELF, error: 'agent sessions are unavailable' });
  assert.match((await mgr.state(null)).problems.map((x) => x.text).join(), /agent sessions are unavailable/);
});
