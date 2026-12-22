// A "Deploy features" session leaves the repo on its normal branch, `local`, so
// Commit, Apply and Update keep working.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createManager } from '../lib/actions.js';
import { g, makeTarball, makeWorld } from './helpers.js';
import { followFeatureDraft } from './fixtures/follow-draft.mjs';

const NAME = 'lpm-npm';
let w;
let mgr;
beforeEach(async () => {
  w = makeWorld();
  await w.mgr.migrate({ name: NAME, origin: 'npm' }, w.log);
  mgr = createManager(w.env, { readSession: async (id) => ({ session: { id, cwd: repo() }, events: [] }) });
});
afterEach(() => { w.cleanup(); });

const repo = () => w.env.repoDir(NAME);
const running = (file) => readFileSync(join(w.env.stableLink(NAME), file), 'utf8');
const branch = () => g(repo(), 'branch', '--show-current');

/** A captured feature, then the prompt "Deploy features" opens for it. */
async function deployFeaturesDraft() {
  await mgr.recordWorkSession({ name: NAME, sessionId: 'session-one' });
  writeFileSync(join(repo(), 'feature.js'), 'export const feature = true;\n');
  await mgr.commit({ name: NAME, message: 'my feature' }, w.log);
  await mgr.apply({ name: NAME }, w.log);
  const [feature] = (await mgr.features({ name: NAME })).features;
  await mgr.prepareFeatures({ name: NAME }, w.log);
  return mgr.featureDraft({ name: NAME, featureIds: [feature.id] });
}

/** A later change of mine goes live, and a newer release of the origin merges in. */
async function commitApplyAndUpdateWork() {
  writeFileSync(join(repo(), 'later.js'), 'export const later = true;\n');
  const { sha } = await mgr.commit({ name: NAME, message: 'later' }, w.log);
  assert.equal(g(repo(), 'rev-parse', 'local'), sha, 'Commit writes to local');
  await mgr.apply({ name: NAME }, w.log);
  assert.equal(running('later.js'), 'export const later = true;\n');

  makeTarball(w.fixtures, NAME, '1.1.0', { 'index.js': 'export const line = "1.1.0";\n' });
  await mgr.checkUpdates({}, w.log);
  assert.equal((await mgr.update({ name: NAME }, w.log)).status, 'merged');
  await mgr.apply({ name: NAME }, w.log);
  assert.equal(running('index.js'), 'export const line = "1.1.0";\n');
  assert.equal(running('later.js'), 'export const later = true;\n');
  assert.equal(branch(), 'local');
}

test('after a Deploy features session the repo is on local, and Commit, Apply and Update work', async () => {
  const draft = await deployFeaturesDraft();
  followFeatureDraft(draft.text, repo());

  assert.equal(branch(), 'local');
  const { commits } = await mgr.commits({ name: NAME });
  assert.ok(commits.some((c) => c.subject === 'replayed features'), 'the result can be picked in Deploy exact commit');
  await commitApplyAndUpdateWork();
});

/** What the 0.3.0 prompt told the agent to do: the repo stays on the replay branch. */
const leftOnReplayBranch = () => g(repo(), 'switch', '-q', '--create', 'lpm-feature-replay-20260101-000000', 'upstream');

test('a repo left on a replay branch goes back to local, and Commit, Apply and Update work', async () => {
  await deployFeaturesDraft();
  for (const action of [
    () => mgr.commit({ name: NAME }, w.log),
    () => mgr.apply({ name: NAME }, w.log),
    () => mgr.setDep({ name: NAME, dep: 'dep-x', range: '' }, w.log),
    () => mgr.update({ name: NAME }, w.log),
  ]) {
    leftOnReplayBranch();
    await action();
    assert.equal(branch(), 'local');
    g(repo(), 'branch', '-q', '-D', 'lpm-feature-replay-20260101-000000');
  }
  await commitApplyAndUpdateWork();
});

test('Finish update moves local, not the replay branch the repo was left on', async () => {
  writeFileSync(join(repo(), 'index.js'), 'export const line = "mine";\n');
  await mgr.commit({ name: NAME }, w.log);
  makeTarball(w.fixtures, NAME, '1.1.0', { 'index.js': 'export const line = "1.1.0";\n' });
  await mgr.checkUpdates({}, w.log);
  assert.equal((await mgr.update({ name: NAME }, w.log)).status, 'conflict');
  const { pending } = (await mgr.state()).plugins.find((p) => p.name === NAME);
  writeFileSync(join(pending.worktree, 'index.js'), 'export const line = "both";\n');
  g(pending.worktree, 'add', 'index.js');
  leftOnReplayBranch();

  await mgr.finish({ name: NAME }, w.log);
  assert.equal(branch(), 'local');
  assert.equal(g(repo(), 'show', 'local:index.js'), 'export const line = "both";');
});

test('preparing Squash or Deploy features finds the repo back on local', async () => {
  for (const action of ['prepareSquash', 'prepareFeatures']) {
    leftOnReplayBranch();
    await mgr[action]({ name: NAME }, w.log);
    assert.equal(branch(), 'local');
    g(repo(), 'branch', '-q', '-D', 'lpm-feature-replay-20260101-000000');
  }
});

test('uncommitted edits on a replay branch are not carried to local: the refusal names them and nothing changes', async () => {
  await deployFeaturesDraft();
  leftOnReplayBranch();
  writeFileSync(join(repo(), 'half.js'), 'export const half = true;\n');
  const before = [g(repo(), 'rev-parse', 'local'), g(repo(), 'rev-parse', 'HEAD'), running('feature.js')];

  for (const action of [
    () => mgr.commit({ name: NAME }, w.log),
    () => mgr.apply({ name: NAME }, w.log),
    () => mgr.update({ name: NAME }, w.log),
  ]) {
    await assert.rejects(action(), (err) => {
      assert.equal(err.code, 'UNCOMMITTED_EDITS');
      assert.equal(err.status, 409);
      assert.match(err.message, /lpm-feature-replay-20260101-000000/);
      assert.match(err.message, /half\.js/);
      assert.match(err.message, /git switch local/);
      return true;
    });
  }
  assert.equal(branch(), 'lpm-feature-replay-20260101-000000');
  assert.deepEqual([g(repo(), 'rev-parse', 'local'), g(repo(), 'rev-parse', 'HEAD'), running('feature.js')], before);
});

test('a session that stops half way leaves Commit, Apply and Update working', async () => {
  const draft = await deployFeaturesDraft();
  followFeatureDraft(draft.text.slice(0, draft.text.indexOf('\n5. ')), repo()); // stops before its commit

  await commitApplyAndUpdateWork();
});
