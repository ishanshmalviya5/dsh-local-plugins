import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { statusLines, uncommittedFiles } from '../lib/git.js';
import { g } from './helpers.js';

// `git status` rewrites a stale index under index.lock. The UI reads status while
// an operation commits, and the commit then fails with "index.lock: File exists".
test('reading status never writes the index, so it cannot make a commit fail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lpm-git-'));
  try {
    g(dir, 'init', '-q');
    writeFileSync(join(dir, 'package.json'), '{}\n');
    g(dir, 'add', '-A');
    g(dir, 'commit', '-q', '-m', 'init');
    utimesSync(join(dir, 'package.json'), new Date(2000, 0, 1), new Date(2000, 0, 1)); // the index is now stale
    const index = readFileSync(join(dir, '.git', 'index'));
    assert.deepEqual(await statusLines(dir), []);
    assert.deepEqual(await uncommittedFiles(dir), []);
    assert.ok(readFileSync(join(dir, '.git', 'index')).equals(index));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
