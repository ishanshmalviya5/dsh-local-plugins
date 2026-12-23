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
  assert.deepEqual(mgr.claimReapply({ name: SELF }), { claimed: false }, 'not before the restart');
  await on('1.1.0', { selfDir }).startup(w.log);
  assert.deepEqual(mgr.claimReapply({ name: SELF }), { claimed: true });
  assert.deepEqual(mgr.claimReapply({ name: SELF }), { claimed: false }, 'a second tab does not start a second agent');
  assert.deepEqual(mgr.claimReapply({ name: NAME }), { claimed: false });

  mgr.reapplyFailed({ name: SELF, error: 'agent sessions are unavailable' });
  assert.match((await mgr.state(null)).problems.map((x) => x.text).join(), /agent sessions are unavailable/);
});

/** An agent got the plugin and stopped half way through the prompt's step 3, with some work of its own. */
async function halfDone({ newRelease }) {
  await applied();
  if (newRelease) makeTarball(w.fixtures, NAME, '1.1.0', { 'index.js': 'export const line = "new";\n' });
  const session = { log: { events: [] } };
  const mgr = on('1.1.0', { readSession: async () => session.log });
  await mgr.startup(w.log);
  await mgr.prepareReapply({ name: NAME }, w.log);
  mgr.reapplyStarted({ name: NAME, sessionId: 's1' });
  const saved = g(repo(), 'rev-parse', 'local');
  g(repo(), 'merge', '--no-commit', '--no-ff', '-s', 'ours', 'upstream');
  g(repo(), 'read-tree', '-u', '--reset', 'upstream');
  writeFileSync(join(repo(), 'partial.js'), 'export const partial = 1;\n');
  return { mgr, session, saved };
}

test('a second Reapply is refused while one is running, and the repo is not touched', async () => {
  const { mgr, saved } = await halfDone({ newRelease: false });
  const before = g(repo(), 'status', '--porcelain');
  await assert.rejects(mgr.prepareReapply({ name: NAME }, w.log), { code: 'REAPPLY_RUNNING' });
  assert.equal(g(repo(), 'rev-parse', 'local'), saved);
  assert.equal(g(repo(), 'status', '--porcelain'), before);
  mgr.reapplyFailed({ name: NAME, error: 'from a page whose click was refused' });
  assert.equal(reg().plugins[NAME].reapply.status, 'running');
});

test('a second click before the agent has started is refused too', async () => {
  await applied();
  const mgr = on('1.1.0');
  await mgr.startup(w.log);
  await mgr.prepareReapply({ name: NAME }, w.log);
  assert.equal((await mgr.state(null)).plugins[0].reapply.status, 'starting');
  await assert.rejects(mgr.prepareReapply({ name: NAME }, w.log), { code: 'REAPPLY_RUNNING' });
});

for (const newRelease of [false, true]) {
  test(`a retry after an interrupted Reapply never commits the half-done tree (${newRelease ? 'merge unfinished' : 'no new release'})`, async () => {
    const { mgr, session, saved } = await halfDone({ newRelease });
    session.log = ended({ kind: 'error', error: { message: 'stopped' } });
    await mgr.state(null);
    await mgr.prepareReapply({ name: NAME }, w.log);
    assert.equal(g(repo(), 'rev-parse', 'local'), saved, 'nothing was committed');
    assert.equal(g(repo(), 'status', '--porcelain'), '');
    assert.equal(g(repo(), 'show', 'local:mine.js'), 'export const mine = 1;');
    assert.throws(() => g(repo(), 'rev-parse', '--verify', 'MERGE_HEAD'));
    assert.equal(g(repo(), 'show', 'stash@{0}^3:partial.js'), 'export const partial = 1;', 'the unfinished work is kept');
  });
}

/** The process that started the agent is gone: what a restart leaves in the registry. */
function killOwner() {
  const r = reg();
  r.plugins[NAME].reapply.pid = 2 ** 22 + 1; // no such process
  writeFileSync(w.env.registryFile, JSON.stringify(r));
}

test('a Reapply whose dsh was restarted is failed and can be tried again, not running forever', async () => {
  await applied();
  const mgr = on('1.1.0', { readSession: async () => ({ events: [] }) });
  await mgr.startup(w.log);
  await mgr.prepareReapply({ name: NAME }, w.log);
  mgr.reapplyStarted({ name: NAME, sessionId: 's1' });
  assert.equal((await mgr.state(null)).plugins[0].reapply.status, 'running');
  assert.equal(await mgr.reapplyRunning(), NAME);

  killOwner();
  const [plugin] = (await mgr.state(null)).plugins;
  assert.equal(plugin.reapply.status, 'failed');
  assert.match(plugin.reapply.error, /restarted before the agent finished/);
  assert.equal(await mgr.reapplyRunning(), null);
  await mgr.prepareReapply({ name: NAME }, w.log);
});

test('a turn that the agent did not finish is failed, not running', async () => {
  await applied();
  const mgr = on('1.1.0', { readSession: async () => ended({ kind: 'aborted' }) });
  await mgr.startup(w.log);
  mgr.reapplyStarted({ name: NAME, sessionId: 's1' });
  assert.equal((await mgr.state(null)).plugins[0].reapply.status, 'failed');
});

test('the automatic Reapply waits for the restart that follows the reset', async () => {
  const selfDir = fileURLToPath(new URL('..', import.meta.url));
  await applied();
  const mgr = on('1.1.0', { selfDir });
  await mgr.startup(w.log);
  const r = reg();
  r.restartNeeded = true;
  r.plugins[NAME].reapply.auto = true;
  writeFileSync(w.env.registryFile, JSON.stringify(r));
  assert.deepEqual(mgr.claimReapply({ name: NAME }), { claimed: false });
  await on('1.1.0', { selfDir }).startup(w.log);
  assert.deepEqual(mgr.claimReapply({ name: NAME }), { claimed: true });
});

test('Commit is neither offered nor allowed while a Reapply agent is working, and the agent can still use git (#51)', async () => {
  await applied();
  let log;
  const mgr = on('1.1.0', { readSession: async () => log });
  await mgr.startup(w.log);
  await mgr.prepareReapply({ name: NAME }, w.log);
  mgr.reapplyStarted({ name: NAME, sessionId: 's1' });
  writeFileSync(join(repo(), 'half.js'), 'half done\n');
  const head = () => g(repo(), 'rev-parse', 'local');
  const before = head();

  assert.ok(!(await mgr.state(null)).plugins[0].status.allowed.includes('commit'));
  await assert.rejects(mgr.commit({ name: NAME }, w.log), (err) => err.code === 'REAPPLY_RUNNING' && err.status === 409);
  assert.equal(head(), before);
  assert.equal(reg().plugins[NAME].lastError, null, 'a refused click is not an error of the plugin');

  g(repo(), 'add', '-A'); // the agent's own commit
  g(repo(), 'commit', '-q', '-m', 'reapply');
  writeFileSync(join(repo(), 'later.js'), 'mine\n');
  log = ended({ kind: 'completed' });
  assert.ok((await mgr.state(null)).plugins[0].status.allowed.includes('commit'));
  await mgr.commit({ name: NAME }, w.log);
  assert.notEqual(head(), before);
});
