// Unit tests for the browser suite's option parsing (test/browser/options.mjs).
// No browser, no dsh, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatCount, versionsToTest, workerCount, MAX_REPEAT, MAX_WORKERS } from './browser/options.mjs';

test('repeat is 1 when DSH_BROWSER_REPEAT is unset or empty', () => {
  assert.equal(repeatCount(undefined), 1);
  assert.equal(repeatCount(''), 1);
});

test('repeat accepts whole numbers from 1 to the maximum', () => {
  assert.equal(repeatCount('1'), 1);
  assert.equal(repeatCount('10'), 10);
  assert.equal(repeatCount(String(MAX_REPEAT)), MAX_REPEAT);
});

test('repeat refuses zero, negatives, fractions, words and values above the maximum', () => {
  for (const bad of ['0', '-1', '2.5', 'ten', '10x', ' 10', `${MAX_REPEAT + 1}`]) {
    assert.throws(() => repeatCount(bad), /DSH_BROWSER_REPEAT/, `accepted ${JSON.stringify(bad)}`);
  }
});

test('the suite runs on dsh 0.2.2-rc.5 and on the latest release', () => {
  assert.deepEqual(versionsToTest(undefined, '0.3.0'), ['0.2.2-rc.5', '0.3.0']);
  assert.deepEqual(versionsToTest('', '0.2.2-rc.5'), ['0.2.2-rc.5']); // never the same version twice
});

test('DSH_VERSION narrows the run to one version', () => {
  assert.deepEqual(versionsToTest('0.3.0-rc.4', '0.3.0'), ['0.3.0-rc.4']);
});

test('DSH_BROWSER_WORKERS names the number of workers; 1 runs the files one after another', () => {
  const laptop = { cpus: 10, memoryGb: 16 };
  assert.equal(workerCount('1', laptop), 1);
  assert.equal(workerCount('6', laptop), 6);
  assert.equal(workerCount(String(MAX_WORKERS), laptop), MAX_WORKERS);
});

test('workers refuses zero, fractions, words and values above the maximum', () => {
  for (const bad of ['0', '-1', '1.5', 'four', ' 2', `${MAX_WORKERS + 1}`]) {
    assert.throws(() => workerCount(bad, { cpus: 10, memoryGb: 16 }), /DSH_BROWSER_WORKERS/, `accepted ${JSON.stringify(bad)}`);
  }
});

test('unset, the number of workers follows what the machine can carry', () => {
  assert.equal(workerCount(undefined, { cpus: 10, memoryGb: 16 }), 3);
  assert.equal(workerCount('', { cpus: 32, memoryGb: 64 }), 4); // no more than four unasked
  assert.equal(workerCount(undefined, { cpus: 12, memoryGb: 8 }), 2); // memory limits it
  assert.equal(workerCount(undefined, { cpus: 2, memoryGb: 4 }), 1);
});
