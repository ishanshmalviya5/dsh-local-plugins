// Unit tests for the per-file dsh copies (test/browser/copies.mjs): a copy must
// not keep any absolute symlink or text reference to the prepared original.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyPrepared, assertNoReferences } from './browser/copies.mjs';

function prepare() {
  const root = mkdtempSync(join(tmpdir(), 'copies-test-'));
  const prepared = join(root, 'prepared', '.dsh-test');
  mkdirSync(join(prepared, 'home', 'profiles', 'p'), { recursive: true });
  mkdirSync(join(prepared, 'npm', 'node_modules'), { recursive: true });
  writeFileSync(join(prepared, 'home', 'profiles', 'p', 'package.json'), JSON.stringify({ dependencies: { x: `link:${prepared}/home/x` } }));
  writeFileSync(join(prepared, 'home', 'x.txt'), 'plain text');
  writeFileSync(join(prepared, 'home', 'bin.dat'), Buffer.from([0, 1, 2, prepared.length % 256]));
  symlinkSync(join(prepared, 'home', 'x.txt'), join(prepared, 'npm', 'node_modules', 'abs-link'));
  symlinkSync('../../home/x.txt', join(prepared, 'npm', 'node_modules', 'rel-link'));
  return { root, prepared };
}

test('a copy has its absolute symlinks and text references rewritten to itself', () => {
  const { root, prepared } = prepare();
  const dest = join(root, 'runs', '0', '.dsh-test');
  const n = copyPrepared(prepared, dest);
  // the absolute symlink and the JSON reference; the relative link already resolves inside the copy
  assert.equal(n, 2);
  assert.equal(readlinkSync(join(dest, 'npm', 'node_modules', 'abs-link')), join(dest, 'home', 'x.txt'));
  assert.equal(readlinkSync(join(dest, 'npm', 'node_modules', 'rel-link')), '../../home/x.txt');
  const pkg = readFileSync(join(dest, 'home', 'profiles', 'p', 'package.json'), 'utf8');
  assert.ok(pkg.includes(join(dest, 'home', 'x')) && !pkg.includes(prepared));
  assert.deepEqual(assertNoReferences(dest, prepared), []);
});

test('the prepared original is left untouched by copying', () => {
  const { prepared } = prepare();
  const before = readFileSync(join(prepared, 'home', 'profiles', 'p', 'package.json'), 'utf8');
  copyPrepared(prepared, join(prepared, '..', 'copy', '.dsh-test'));
  assert.equal(readFileSync(join(prepared, 'home', 'profiles', 'p', 'package.json'), 'utf8'), before);
  assert.ok(lstatSync(join(prepared, 'npm', 'node_modules', 'abs-link')).isSymbolicLink());
});

test('assertNoReferences reports a copy that still points at the original', () => {
  const { prepared } = prepare();
  const leftover = assertNoReferences(prepared, prepared);
  assert.ok(leftover.some((l) => l.startsWith('symlink')), 'absolute symlink reported');
  assert.ok(leftover.some((l) => l.startsWith('text')), 'text reference reported');
});
