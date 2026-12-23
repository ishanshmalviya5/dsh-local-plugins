import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { createManager } from '../lib/actions.js';
import { g, makeWorld } from './helpers.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => { w.cleanup(); });

const FEATURE_SECRET = 'password=not-a-real-secret';
const CORE = '@deepseek-ai/dsh-fake-core';
const rawGit = (dir, ...args) => execFileSync('git', [
  '-c', 'user.name=t',
  '-c', 'user.email=t@t',
  ...args,
], { cwd: dir, encoding: 'utf8' });

async function trackedManager(sessions) {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const reads = [];
  const mgr = createManager(w.env, {
    async readSession(sessionId) {
      reads.push(sessionId);
      if (!sessions.has(sessionId)) throw new Error(`missing fake session ${sessionId}`);
      const snapshot = structuredClone(sessions.get(sessionId));
      if (!snapshot.session) snapshot.session = { id: sessionId, cwd: w.env.repoDir('lpm-npm') };
      return snapshot;
    },
  });
  return { mgr, reads };
}

function assertArtifact(feature, repo) {
  assert.equal(typeof feature.id, 'string');
  assert.equal(feature.plugin, 'lpm-npm');
  assert.equal(typeof feature.createdAt, 'string');
  assert.ok(Number.isFinite(Date.parse(feature.createdAt)));
  assert.equal(feature.path, join(repo, '.git', 'lpm', 'features', feature.id));
  assert.ok(existsSync(feature.path));

  assert.ok(feature.artifacts && typeof feature.artifacts === 'object');
  assert.deepEqual(Object.keys(feature.artifacts).sort(), [
    'base', 'commit', 'manifest', 'patch', 'session', 'summary', 'touched',
  ]);
  for (const file of Object.values(feature.artifacts)) {
    assert.equal(typeof file, 'string');
    const withinFeature = relative(feature.path, file);
    assert.notEqual(withinFeature, '');
    assert.ok(!withinFeature.startsWith(`..${sep}`) && withinFeature !== '..');
    assert.ok(existsSync(file), file);
  }
  assert.equal(feature.manifestPath, feature.artifacts.manifest);
}

test('a normal local apply captures one exact, redacted feature artifact; an explicit ref neither captures nor consumes the work binding', async () => {
  const session = {
    id: 'session-feature-one',
    messages: [
      { role: 'user', content: 'Add the feature.' },
      { role: 'assistant', content: `remember ${FEATURE_SECRET} while implementing` },
    ],
    metadata: { safe: true, apiKey: 'raw-secret-value' },
  };
  const { mgr, reads } = await trackedManager(new Map([[session.id, session]]));
  const repo = w.env.repoDir('lpm-npm');
  const base = g(repo, 'rev-parse', 'local');

  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: session.id });

  writeFileSync(join(repo, 'index.js'), 'export const line = "feature";\n');
  writeFileSync(join(repo, 'feature.js'), 'export const feature = true;\n');
  const committed = await mgr.commit({ name: 'lpm-npm', message: 'feature work for person@example.test' }, w.log);
  const commit = committed.sha;
  const patch = rawGit(repo, 'diff', '--binary', '--full-index', base, commit);
  const touched = ['feature.js', 'index.js'];

  await mgr.apply({ name: 'lpm-npm', ref: base }, w.log);
  assert.deepEqual(reads, [], 'rollback must not read or consume the bound session');
  assert.deepEqual((await mgr.features({ name: 'lpm-npm' })).features, []);

  await mgr.apply({ name: 'lpm-npm' }, w.log);
  const captured = (await mgr.features({ name: 'lpm-npm' })).features;
  assert.equal(captured.length, 1);
  const [feature] = captured;
  assertArtifact(feature, repo);
  assert.equal(feature.sessionId, session.id);
  assert.equal(feature.base, base);
  assert.equal(feature.commit, commit);
  assert.deepEqual(feature.touchedFiles, touched);
  assert.equal(feature.name, 'feature work for ***@***');
  assert.match(feature.description, /Add the feature/);
  assert.ok(feature.behaviorChanges.length > 0);
  assert.equal(readFileSync(feature.artifacts.base, 'utf8').trim(), base);
  assert.equal(readFileSync(feature.artifacts.commit, 'utf8').trim(), commit);
  assert.equal(readFileSync(feature.artifacts.patch, 'utf8'), patch);
  assert.deepEqual(JSON.parse(readFileSync(feature.artifacts.touched, 'utf8')), touched);

  const persistedSession = JSON.parse(readFileSync(feature.artifacts.session, 'utf8'));
  assert.equal(persistedSession.id, session.id);
  assert.equal(persistedSession.messages[0].content, session.messages[0].content);
  assert.equal(persistedSession.metadata.safe, true);
  assert.equal(persistedSession.metadata.apiKey, '***');
  assert.ok(!JSON.stringify(persistedSession).includes('raw-secret-value'));
  assert.ok(!JSON.stringify(persistedSession).includes(FEATURE_SECRET));
  assert.match(persistedSession.messages[1].content, /\*\*\*/);

  const manifest = JSON.parse(readFileSync(feature.artifacts.manifest, 'utf8'));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.id, feature.id);
  assert.equal(manifest.plugin, 'lpm-npm');
  assert.equal(manifest.sessionId, session.id);
  assert.equal(manifest.base, base);
  assert.equal(manifest.commit, commit);
  assert.deepEqual(manifest.touchedFiles, touched);
  assert.equal(manifest.name, feature.name);
  assert.equal(manifest.description, feature.description);
  assert.deepEqual(manifest.behaviorChanges, feature.behaviorChanges);
  const summary = readFileSync(feature.artifacts.summary, 'utf8');
  assert.match(summary, /feature work/);
  assert.doesNotMatch(summary, /person@example\.test/);
  assert.match(summary, /Add the feature/);
  assert.match(summary, /implement/i);
  for (const kind of ['base', 'commit', 'patch', 'session', 'summary', 'touched']) {
    assert.equal(resolve(feature.path, manifest.artifacts[kind]), feature.artifacts[kind]);
  }

  await mgr.apply({ name: 'lpm-npm' }, w.log);
  assert.equal((await mgr.features({ name: 'lpm-npm' })).features.length, 1, 'binding is consumed once');
  assert.deepEqual(reads, [session.id]);
});

test('Apply deploys the exact commit staged for capture when local advances during session reading', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const repo = w.env.repoDir('lpm-npm');
  let raced = false;
  const mgr = createManager(w.env, {
    async readSession(sessionId) {
      if (!raced) {
        raced = true;
        writeFileSync(join(repo, 'later.js'), 'export const later = true;\n');
        g(repo, 'add', '-A');
        g(repo, 'commit', '-q', '-m', 'later commit');
      }
      return { session: { id: sessionId, cwd: repo }, events: [] };
    },
  });
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'racing-session' });
  writeFileSync(join(repo, 'feature.js'), 'export const feature = true;\n');
  await mgr.commit({ name: 'lpm-npm', message: 'captured feature' }, w.log);
  const applied = g(repo, 'rev-parse', 'local');
  const result = await mgr.apply({ name: 'lpm-npm' }, w.log);
  const latestLocal = g(repo, 'rev-parse', 'local');

  assert.notEqual(latestLocal, applied);
  assert.equal(result.deployedSha, applied);
  const [feature] = (await mgr.features({ name: 'lpm-npm' })).features;
  assert.equal(feature.commit, applied);
  assert.throws(() => g(repo, 'show', `${result.deployedSha}:later.js`));
});

test('feature listing is plugin-scoped and reconstruction drafts describe only selected, valid artifacts', async () => {
  const sessions = new Map([
    ['session-one', { id: 'session-one', messages: [{ role: 'user', content: 'first feature' }] }],
    ['session-two', { id: 'session-two', messages: [{ role: 'user', content: 'second feature' }] }],
    ['session-other', { id: 'session-other', messages: [{ role: 'user', content: 'other plugin' }] }],
  ]);
  const { mgr } = await trackedManager(sessions);
  await mgr.migrate({ name: CORE, origin: 'npm' }, w.log);

  const repo = w.env.repoDir('lpm-npm');
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'session-one' });
  writeFileSync(join(repo, 'index.js'), 'export const line = "one";\n');
  writeFileSync(join(repo, 'feature-one.js'), 'export const one = true;\n');
  await mgr.commit({ name: 'lpm-npm' }, w.log);
  await mgr.apply({ name: 'lpm-npm' }, w.log);

  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'session-two' });
  writeFileSync(join(repo, 'feature-two.js'), 'export const two = true;\n');
  await mgr.commit({ name: 'lpm-npm' }, w.log);
  await mgr.apply({ name: 'lpm-npm' }, w.log);

  const listed = (await mgr.features({ name: 'lpm-npm' })).features;
  assert.equal(listed.length, 2);
  const first = listed.find((feature) => feature.sessionId === 'session-one');
  const secondFeature = listed.find((feature) => feature.sessionId === 'session-two');
  assert.ok(first);
  assert.ok(secondFeature);
  assert.ok(listed.every((feature) => feature.plugin === 'lpm-npm'));

  const draft = await mgr.featureDraft({
    name: 'lpm-npm',
    featureIds: [secondFeature.id],
  });
  assert.equal(draft.path, repo);
  const instructions = draft.text ?? draft.instructions;
  assert.equal(typeof instructions, 'string');
  assert.ok(instructions.length > 0);
  assert.match(instructions, /reconstruct|replay|apply.*feature/i);
  assert.match(instructions, /session-two/);
  assert.match(instructions, /feature work|second feature/i);
  assert.ok(instructions.includes(secondFeature.commit), 'selected commit metadata reaches the draft');
  assert.match(instructions, /session-one/, 'dependent feature context is included');
  assert.match(instructions, /git worktree add -b lpm-feature-replay-\S+ \S+ upstream/);
  assert.doesNotMatch(instructions, /git branch --force local/);
  assert.match(instructions, /git -C \S+ apply --3way/);
  for (const file of Object.values(secondFeature.artifacts)) assert.ok(instructions.includes(relative(repo, file)), file);
  for (const file of Object.values(first.artifacts)) assert.ok(instructions.includes(relative(repo, file)), file);
  assert.ok(!instructions.includes(repo), 'feature draft does not expose the private absolute repo path');
  assert.ok(!instructions.includes(repo.split('home/').at(-1)), 'draft paths are workspace-relative');

  const coreRepo = w.env.repoDir(CORE);
  await mgr.recordWorkSession({ name: CORE, sessionId: 'session-other' });
  writeFileSync(join(coreRepo, 'lib', 'other.js'), 'export const other = true;\n');
  await mgr.commit({ name: CORE }, w.log);
  await mgr.apply({ name: CORE }, w.log);
  const [foreign] = (await mgr.features({ name: CORE })).features;
  assert.ok(foreign);
  assert.equal(foreign.plugin, CORE);

  await assert.rejects(
    mgr.featureDraft({ name: 'lpm-npm', featureIds: ['unknown-feature'] }),
    /unknown feature/i,
  );
  await assert.rejects(
    mgr.featureDraft({ name: 'lpm-npm', featureIds: [foreign.id] }),
    /unknown feature/i,
  );
  assert.deepEqual(
    (await mgr.features({ name: 'lpm-npm' })).features.map((feature) => feature.id).sort(),
    listed.map((feature) => feature.id).sort(),
    'selection is read-only',
  );

  await assert.rejects(
    mgr.recordWorkSession({ name: 'not-tracked', sessionId: 'session-other' }),
    /not tracked/i,
  );
});

test('the exact-commit picker includes commits made on feature replay branches', async () => {
  const { mgr } = await trackedManager(new Map());
  const repo = w.env.repoDir('lpm-npm');
  g(repo, 'checkout', '-q', '-b', 'lpm-feature-replay-test', 'upstream');
  writeFileSync(join(repo, 'replayed.js'), 'export const replayed = true;\n');
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'replayed feature');
  const replaySha = g(repo, 'rev-parse', 'HEAD');
  g(repo, 'checkout', '-q', 'local');

  const { commits } = await mgr.commits({ name: 'lpm-npm' });
  assert.ok(commits.some((commit) => commit.sha === replaySha && commit.subject === 'replayed feature'));
});

test('multiple Work on it sessions become separate features at the next Apply', async () => {
  const sessions = new Map([
    ['session-first', { id: 'session-first', messages: [{ role: 'user', content: 'first change' }] }],
    ['session-second', { id: 'session-second', messages: [{ role: 'user', content: 'second change' }] }],
  ]);
  const { mgr, reads } = await trackedManager(sessions);
  const repo = w.env.repoDir('lpm-npm');

  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'session-first' });
  writeFileSync(join(repo, 'first.js'), 'export const first = true;\n');
  await mgr.commit({ name: 'lpm-npm', message: 'first change' }, w.log);
  const firstCommit = g(repo, 'rev-parse', 'local');
  await mgr.apply({ name: 'lpm-npm' }, w.log);

  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'session-second' });
  writeFileSync(join(repo, 'second.js'), 'export const second = true;\n');
  await mgr.commit({ name: 'lpm-npm', message: 'second change' }, w.log);
  const secondCommit = g(repo, 'rev-parse', 'local');

  await mgr.apply({ name: 'lpm-npm' }, w.log);
  const features = (await mgr.features({ name: 'lpm-npm' })).features.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  assert.equal(features.length, 2);
  const first = features.find((feature) => feature.sessionId === 'session-first');
  const second = features.find((feature) => feature.sessionId === 'session-second');
  assert.equal(first.commit, firstCommit);
  assert.equal(second.commit, secondCommit);
  assert.deepEqual(first.touchedFiles, ['first.js']);
  assert.deepEqual(second.touchedFiles, ['second.js']);
  assert.deepEqual(reads, ['session-first', 'session-second']);
});

test('same-base Work sessions are coalesced into one feature with every session context', async () => {
  const sessions = new Map([
    ['abandoned-session', { id: 'abandoned-session', messages: [{ role: 'user', content: 'abandoned' }] }],
    ['real-session', { id: 'real-session', messages: [{ role: 'user', content: 'real work' }] }],
  ]);
  const { mgr, reads } = await trackedManager(sessions);
  const repo = w.env.repoDir('lpm-npm');
  const base = g(repo, 'rev-parse', 'local');
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'abandoned-session', base });
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'real-session', base });
  writeFileSync(join(repo, 'real-feature.js'), 'export const real = true;\n');
  await mgr.commit({ name: 'lpm-npm' }, w.log);
  await mgr.apply({ name: 'lpm-npm' }, w.log);

  const features = (await mgr.features({ name: 'lpm-npm' })).features;
  assert.equal(features.length, 1);
  assert.equal(features[0].sessionId, 'abandoned-session');
  assert.deepEqual(features[0].sessionIds, ['abandoned-session', 'real-session']);
  assert.deepEqual(reads, ['abandoned-session', 'real-session']);
  const summary = readFileSync(features[0].artifacts.summary, 'utf8');
  assert.match(summary, /abandoned/);
  assert.match(summary, /real work/);
});

test('applying without changes consumes an abandoned Work binding so a fresh session can start', async () => {
  const { mgr } = await trackedManager(new Map());
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'abandoned-session' });
  const before = g(w.env.repoDir('lpm-npm'), 'rev-parse', 'local');
  await mgr.apply({ name: 'lpm-npm' }, w.log);
  assert.equal(g(w.env.repoDir('lpm-npm'), 'rev-parse', 'local'), before);
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'fresh-session' });
});

test('a Work-on-it binding cannot capture a session from another workspace', async () => {
  const { mgr } = await trackedManager(new Map([[
    'foreign-session',
    {
      session: { id: 'foreign-session', cwd: join(w.base, 'another-workspace') },
      events: [{ type: 'user/message', data: { text: 'private text' } }],
    },
  ]]));
  const repo = w.env.repoDir('lpm-npm');
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'foreign-session' });
  writeFileSync(join(repo, 'safe-change.js'), 'export const safe = true;\n');
  await mgr.commit({ name: 'lpm-npm' }, w.log);
  await mgr.apply({ name: 'lpm-npm' }, w.log);

  const [feature] = (await mgr.features({ name: 'lpm-npm' })).features;
  const stored = JSON.parse(readFileSync(feature.artifacts.session, 'utf8'));
  assert.equal(stored.status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(stored), /private text|another-workspace/);
});

test('an Apply with no changes consumes an empty Work session without creating a feature', async () => {
  const { mgr, reads } = await trackedManager(new Map([[
    'empty-session',
    { id: 'empty-session', messages: [{ role: 'user', content: 'only inspect' }] },
  ]]));
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'empty-session' });
  await mgr.apply({ name: 'lpm-npm' }, w.log);
  assert.deepEqual((await mgr.features({ name: 'lpm-npm' })).features, []);
  assert.deepEqual(reads, []);
});

test('a session whose workspace is the repo behind a symlink still keeps its requests', async () => {
  const alias = join(w.base, 'alias');
  const { mgr } = await trackedManager(new Map([[
    'aliased-session',
    { session: { id: 'aliased-session', cwd: alias }, events: [{ type: 'user/message', data: { content: [{ type: 'text', text: 'Add a greeting.' }] } }] },
  ]]));
  const repo = w.env.repoDir('lpm-npm');
  symlinkSync(repo, alias, 'junction');
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'aliased-session' });
  writeFileSync(join(repo, 'greeting.js'), 'export const hello = true;\n');
  await mgr.commit({ name: 'lpm-npm' }, w.log);
  await mgr.apply({ name: 'lpm-npm' }, w.log);

  const [feature] = (await mgr.features({ name: 'lpm-npm' })).features;
  assert.match(readFileSync(feature.artifacts.summary, 'utf8'), /## User requests\n- Add a greeting\./);
});

// The shape dsh's readSession returns: an event log, where what dsh itself tells
// the model is also a user message, marked by its source.
const userMessage = (text, kind) => ({ type: 'user/message', data: { role: 'user', source: { kind }, content: [{ type: 'text', text }] } });

test('a summary holds what I asked in a dsh session, not what dsh added to it', async () => {
  const { mgr } = await trackedManager(new Map([['dsh-session', {
    events: [
      userMessage('Add a greeting command.', 'user'),
      userMessage('<system-reminder>Current working directory</system-reminder>', 'session-context'),
      { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } } },
      userMessage('Make it say hello twice.', 'user'),
      userMessage('<system-reminder>Time sampled</system-reminder>', 'time-context'),
    ],
  }]]));
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'dsh-session' });
  writeFileSync(join(w.env.repoDir('lpm-npm'), 'greeting.js'), 'export const hello = true;\n');
  await mgr.commit({ name: 'lpm-npm' }, w.log);
  await mgr.apply({ name: 'lpm-npm' }, w.log);

  const [feature] = (await mgr.features({ name: 'lpm-npm' })).features;
  const summary = readFileSync(feature.artifacts.summary, 'utf8');
  assert.equal(summary.split('## User requests\n')[1].split('\n\n')[0], '- Add a greeting command.\n- Make it say hello twice.');
  assert.equal(feature.name, 'Make it say hello twice.');
  assert.equal(feature.description, 'Make it say hello twice.');
});

test('a summary holds the agent\'s replies from a dsh session, without its reasoning', async () => {
  const { mgr } = await trackedManager(new Map([['dsh-session', {
    events: [
      userMessage('Add a greeting command.', 'user'),
      { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: 'Let me think.' }, { type: 'text', text: 'Added the greeting command.' }] } } },
    ],
  }]]));
  await mgr.recordWorkSession({ name: 'lpm-npm', sessionId: 'dsh-session' });
  writeFileSync(join(w.env.repoDir('lpm-npm'), 'greeting.js'), 'export const hello = true;\n');
  await mgr.commit({ name: 'lpm-npm' }, w.log);
  await mgr.apply({ name: 'lpm-npm' }, w.log);

  const [feature] = (await mgr.features({ name: 'lpm-npm' })).features;
  const summary = readFileSync(feature.artifacts.summary, 'utf8');
  assert.equal(summary.split('## Captured agent context\n')[1].trim(), '- Added the greeting command.');
  assert.ok(feature.behaviorChanges.includes('Added the greeting command.'));
});
