import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld } from './helpers.js';
import { loadRegistry, saveRegistry } from '../lib/registry.js';
import { createGitInspector } from '../lib/gitstate.js';
import { mapLimit } from '../lib/pool.js';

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
