import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld } from './helpers.js';
import { loadRegistry, saveRegistry } from '../lib/registry.js';
import { createGitInspector } from '../lib/gitstate.js';
import * as pool from '../lib/pool.js';

const { mapLimit } = pool;

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => w.cleanup());
const repo = (n) => w.env.repoDir(n);

test('mapLimit keeps order and never exceeds the limit', async () => {
  let active = 0; let peak = 0;
  const r = await mapLimit([5, 1, 4, 2, 3, 0], 2, async (n) => {
    active++; peak = Math.max(peak, active);
    await new Promise((res) => setTimeout(res, n * 3));
    active--; return n * 10;
  });
  assert.deepEqual(r, [50, 10, 40, 20, 30, 0]);
  assert.ok(peak <= 2 && peak >= 1);
  assert.deepEqual(await mapLimit([], 4, async (x) => x), []);
});

test('mapStaged prepares at the exact limit before committing serially in input order', async () => {
  const items = ['alpha', 'beta', 'gamma', 'delta'];
  const deferred = () => {
    let resolve;
    const promise = new Promise((res) => { resolve = res; });
    return { promise, resolve };
  };
  const gates = new Map(items.map((item) => [item, deferred()]));
  const startedAt = new Map(items.map((item) => [item, deferred()]));
  const starts = [];
  const prepared = [];
  const commits = [];
  let active = 0;
  let peak = 0;
  let commitActive = 0;
  let commitPeak = 0;

  const pending = pool.mapStaged(items, 2, async (item) => {
    starts.push(item);
    startedAt.get(item).resolve();
    active++;
    peak = Math.max(peak, active);
    await gates.get(item).promise;
    active--;
    const result = `prepared:${item}`;
    prepared.push(result);
    return result;
  }, async (result) => {
    assert.equal(active, 0, 'commits must wait for every preparation');
    commitActive++;
    commitPeak = Math.max(commitPeak, commitActive);
    commits.push(result);
    await Promise.resolve();
    commitActive--;
    return `committed:${result.slice('prepared:'.length)}`;
  });

  await Promise.all([startedAt.get('alpha').promise, startedAt.get('beta').promise]);
  assert.deepEqual(prepared, []);
  assert.equal(peak, 2);
  assert.deepEqual(starts, ['alpha', 'beta']);

  gates.get('beta').resolve();
  await startedAt.get('gamma').promise;
  assert.deepEqual(starts, ['alpha', 'beta', 'gamma']);
  assert.equal(peak, 2);
  assert.deepEqual(commits, []);

  gates.get('gamma').resolve();
  await startedAt.get('delta').promise;
  assert.deepEqual(starts, ['alpha', 'beta', 'gamma', 'delta']);
  assert.equal(peak, 2);
  assert.deepEqual(commits, []);

  gates.get('delta').resolve();
  gates.get('alpha').resolve();
  assert.deepEqual(await pending, [
    'committed:alpha',
    'committed:beta',
    'committed:gamma',
    'committed:delta',
  ]);
  assert.equal(peak, 2);
  assert.equal(commitPeak, 1);
  assert.deepEqual(prepared, [
    'prepared:beta',
    'prepared:gamma',
    'prepared:delta',
    'prepared:alpha',
  ]);
  assert.deepEqual(commits, items.map((item) => `prepared:${item}`));
});

test('mapStaged rejects a preparation failure without committing anything', async () => {
  const failure = new Error('prepare failed');
  const commits = [];

  await assert.rejects(
    pool.mapStaged(['first', 'broken', 'last'], 2, async (item) => {
      await Promise.resolve();
      if (item === 'broken') throw failure;
      return `prepared:${item}`;
    }, async (result) => {
      commits.push(result);
      return result;
    }),
    (error) => error === failure,
  );

  assert.deepEqual(commits, []);
});

test('mapStaged preserves completed commits and rejects on commit failure', async () => {
  const failure = new Error('commit failed');
  const completed = [];
  const attempted = [];

  await assert.rejects(
    pool.mapStaged(['alpha', 'beta', 'gamma'], 3, async (item) => `prepared:${item}`, async (result) => {
      attempted.push(result);
      if (result === 'prepared:beta') throw failure;
      const committed = `committed:${result.slice('prepared:'.length)}`;
      completed.push(committed);
      return committed;
    }),
    (error) => error === failure,
  );

  assert.deepEqual(attempted, ['prepared:alpha', 'prepared:beta']);
  assert.deepEqual(completed, ['committed:alpha']);
});

test('git inspector: cached within the TTL, refreshed after it, on demand and on invalidate; registry fields stay live', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const p = loadRegistry(w.env.registryFile).plugins['lpm-npm'];
  let t = 1000;
  const insp = createGitInspector(w.env, { ttlMs: 10_000, now: () => t });
  assert.equal((await insp.inspect(p)).uncommitted, 0);
  writeFileSync(join(repo('lpm-npm'), 'index.js'), 'export const x = 1;\n');
  assert.equal((await insp.inspect(p)).uncommitted, 0, 'served from the cache inside the TTL');
  assert.equal((await insp.inspect({ ...p, pending: { conflicts: ['a.js'] } })).mergePending, true, 'registry-derived fields are never cached');
  assert.equal((await insp.inspect(p, { fresh: true })).uncommitted, 1, 'fresh bypasses the cache');
  writeFileSync(join(repo('lpm-npm'), 'other.js'), 'x\n');
  t += 10_001;
  assert.equal((await insp.inspect(p)).uncommitted, 2, 'expired after the TTL');
  writeFileSync(join(repo('lpm-npm'), 'third.js'), 'x\n');
  insp.invalidate();
  assert.equal((await insp.inspect(p)).uncommitted, 3, 'invalidate drops the cache');
  assert.equal(await insp.inspect({ name: 'missing', source: { type: 'npm' } }), null);
});

test('a read that raced with an invalidate is not stored', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const p = loadRegistry(w.env.registryFile).plugins['lpm-npm'];
  const insp = createGitInspector(w.env, { ttlMs: 60_000 });
  const pending = insp.inspect(p);
  insp.invalidate();
  await pending;
  writeFileSync(join(repo('lpm-npm'), 'index.js'), 'export const x = 1;\n');
  assert.equal((await insp.inspect(p)).uncommitted, 1);
});

test('state() is cached between polls but never stale after an operation', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  const st = async (o) => (await w.mgr.state(null, o)).plugins.find((x) => x.name === 'lpm-npm');
  assert.equal((await st()).stats.uncommitted, 0);
  writeFileSync(join(repo('lpm-npm'), 'index.js'), 'export const x = 1;\n');
  assert.equal((await st()).stats.uncommitted, 0, 'a poll inside the TTL is answered from the cache');
  assert.equal((await st({ fresh: true })).stats.uncommitted, 1, 'a user-driven read recomputes');
  writeFileSync(join(repo('lpm-npm'), 'two.js'), 'x\n');
  await w.mgr.commit({ name: 'lpm-npm', message: 'c' }, w.log);
  const after = await st();
  assert.equal(after.stats.uncommitted, 0, 'commit invalidated the cache');
  assert.equal(after.stats.changedVsOriginal, 2);
});

test('a slow update check never overwrites what an op recorded while it ran (abort race)', async () => {
  await w.mgr.migrate({ name: 'lpm-npm', origin: 'npm' }, w.log);
  await w.mgr.checkUpdates({ names: ['lpm-npm'] }, w.log);
  assert.equal(loadRegistry(w.env.registryFile).plugins['lpm-npm'].update.available, false);
  // checkUpdates loads its snapshot synchronously; the check itself then awaits. Play the part of
  // `abort` landing in that window: it records available:true and clears pending.
  const check = w.mgr.checkUpdates({ names: ['lpm-npm'] }, w.log);
  const reg = loadRegistry(w.env.registryFile);
  reg.plugins['lpm-npm'].update = { ...reg.plugins['lpm-npm'].update, available: true, target: 'upstream' };
  saveRegistry(w.env.registryFile, reg);
  await check; // it computed "up to date" from the pre-abort view
  assert.equal(loadRegistry(w.env.registryFile).plugins['lpm-npm'].update.available, true, 'stale check result was discarded');
  // and with nothing in between, the result is still stored
  await w.mgr.checkUpdates({ names: ['lpm-npm'] }, w.log);
  assert.equal(loadRegistry(w.env.registryFile).plugins['lpm-npm'].update.available, false, 'a quiet check still updates the badge');
});
