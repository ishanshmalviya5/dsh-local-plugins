// Unit tests for the browser suite's isolation guard (test/browser/guard.mjs).
// No browser, no dsh, no network: pure path and port checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { assertIsolated } from './browser/guard.mjs';

const realHome = '/fake/real-home';
const tmpHome = '/fake/tmp/dsh-browser-1';
const good = { port: 3092, dshHome: join(tmpHome, '.dsh-test', 'home'), realHome, tmpHome };

test('accepts a non-3080 port and a dsh home inside the temporary HOME', () => {
  assert.doesNotThrow(() => assertIsolated(good));
});

test('refuses port 3080', () => {
  assert.throws(() => assertIsolated({ ...good, port: 3080 }), /3080/);
});

test('refuses the real dsh home (~/.dsh) and anything inside it', () => {
  assert.throws(() => assertIsolated({ ...good, dshHome: join(realHome, '.dsh') }), /real dsh home/);
  assert.throws(() => assertIsolated({ ...good, dshHome: join(realHome, '.dsh', 'profiles') }), /real dsh home/);
});

test('refuses a dsh home outside the temporary HOME', () => {
  assert.throws(() => assertIsolated({ ...good, dshHome: join(realHome, 'other') }), /temporary HOME/);
});

test('refuses a dsh home that only shares a name prefix with the temporary HOME', () => {
  assert.throws(() => assertIsolated({ ...good, dshHome: tmpHome + 'x/home' }), /temporary HOME/);
});
