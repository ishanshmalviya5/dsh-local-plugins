// Unit tests for the browser suite's throwaway clone (test/browser/clone.mjs):
// each run deploys from its own clone, so nothing is registered in this repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cloneHead } from './browser/clone.mjs';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

test('a worktree added in the clone is not registered in the repo, which may itself be a worktree', () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-test-'));
  const repo = join(root, 'repo');
  const checkout = join(root, 'checkout');
  git(root, 'init', '-q', repo);
  writeFileSync(join(repo, 'file'), 'one\n');
  git(repo, 'add', 'file');
  git(repo, 'commit', '-qm', 'one');
  git(repo, 'worktree', 'add', '-q', '-b', 'other', checkout);
  writeFileSync(join(checkout, 'file'), 'two\n');
  git(checkout, 'commit', '-qam', 'two'); // HEAD of the worktree, not of the repo
  const before = git(repo, 'worktree', 'list');

  const clone = join(root, 'run', 'src');
  cloneHead(checkout, clone);
  git(clone, 'worktree', 'add', '-q', '--detach', join(root, 'run', 'deployed'), 'HEAD');

  assert.equal(git(clone, 'rev-parse', 'HEAD'), git(checkout, 'rev-parse', 'HEAD'));
  assert.equal(readFileSync(join(clone, 'file'), 'utf8'), 'two\n');
  assert.equal(git(repo, 'worktree', 'list'), before);
});
