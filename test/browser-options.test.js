// Unit tests for the browser suite's option parsing (test/browser/options.mjs).
// No browser, no dsh, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatCount, versionsToTest, MAX_REPEAT } from './browser/options.mjs';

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
