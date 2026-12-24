// Unit tests for the browser suite's worker pool (test/browser/pool.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { limit, runPool } from './browser/pool.mjs';

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('jobs start in order, at most one per slot at a time', async () => {
  const started = [];
  const busy = new Set();
  await runPool(['a', 'b', 'c', 'd', 'e'], 2, async (job, slot) => {
    assert.ok(!busy.has(slot), `slot ${slot} is already busy`);
    busy.add(slot);
    started.push(job);
    assert.ok(busy.size <= 2);
    await tick();
    busy.delete(slot);
  });
  assert.deepEqual(started, ['a', 'b', 'c', 'd', 'e']);
});

test('one worker runs the jobs one after another', async () => {
  const seen = [];
  await runPool([1, 2, 3], 1, async (job, slot) => {
    seen.push(`start ${job} on ${slot}`);
    await tick();
    seen.push(`end ${job}`);
  });
  assert.deepEqual(seen, ['start 1 on 0', 'end 1', 'start 2 on 0', 'end 2', 'start 3 on 0', 'end 3']);
});

test('a job that throws fails the pool', async () => {
  await assert.rejects(runPool([1, 2], 2, async (job) => { if (job === 2) throw new Error('broke'); }), /broke/);
});

test('limit lets only that many calls run at once, and a failed call frees its place', async () => {
  const gate = limit(2);
  let running = 0;
  let most = 0;
  const work = (fail) => gate(async () => {
    most = Math.max(most, ++running);
    await tick();
    running--;
    if (fail) throw new Error('broke');
    return 'ok';
  });
  const results = await Promise.allSettled([work(true), work(), work(), work(), work()]);
  assert.equal(most, 2);
  assert.deepEqual(results.map((r) => r.status), ['rejected', 'fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
});
