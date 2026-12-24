// Unit tests for the browser suite's progress line (test/browser/progress.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { progressLine } from './browser/progress.mjs';

test('before the first spec there is nothing to estimate from', () => {
  assert.equal(progressLine({ done: 0, total: 50, failed: 0, elapsedMs: 0, specMs: 0, workers: 3 }),
    '0/50 done, 0 failed, elapsed 0s, time left unknown');
});

test('time left is the average spec time for what is left, shared between the workers', () => {
  // 5 specs took 300s together, so 60s each; 45 left on 3 workers is 900s
  assert.equal(progressLine({ done: 5, total: 50, failed: 1, elapsedMs: 130_000, specMs: 300_000, workers: 3 }),
    '5/50 done, 1 failed, elapsed 2m10s, about 15m00s left');
});

test('the last specs cannot be shared between more workers than there are specs', () => {
  assert.equal(progressLine({ done: 49, total: 50, failed: 0, elapsedMs: 3_700_000, specMs: 49 * 60_000, workers: 4 }),
    '49/50 done, 0 failed, elapsed 1h01m40s, about 1m00s left');
});

test('a finished run has no time left', () => {
  assert.equal(progressLine({ done: 2, total: 2, failed: 0, elapsedMs: 9_000, specMs: 8_000, workers: 2 }),
    '2/2 done, 0 failed, elapsed 9s, about 0s left');
});
