import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/release-pack.mjs', import.meta.url));

function repo(version = '1.0.0') {
  const dir = mkdtempSync(join(tmpdir(), 'lpm-rel-'));
  const work = join(dir, 'work');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: work, stdio: 'pipe' });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(dir, 'origin.git')]);
  execFileSync('git', ['init', '-q', '-b', 'main', work]);
  writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'demo', version, scripts: { check: 'node -e 0' } }));
  git('add', '.'); git('commit', '-qm', 'one'); git('tag', 'v1.0.0');
  git('remote', 'add', 'origin', join(dir, 'origin.git')); git('push', '-q', 'origin', 'main');
  const run = () => spawnSync(process.execPath, [script, 'v1.0.0', join(dir, 'out')], { cwd: work, encoding: 'utf8' });
  return { dir, work, git, run };
}

test('packs the pushed tag, not the working tree', () => {
  const r = repo();
  r.git('push', '-q', 'origin', 'v1.0.0');
  writeFileSync(join(r.work, 'package.json'), '{"name":"demo","version":"9.9.9"}');
  const res = r.run();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.ok(existsSync(join(r.dir, 'out', 'demo-1.0.0.tgz')));
  assert.match(res.stdout, /shasum [0-9a-f]{40}/);
});

test('refuses a tag that is not pushed', () => {
  const res = repo().run();
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not pushed/);
});

test('refuses a tag whose version does not match', () => {
  const r = repo('1.0.1');
  r.git('push', '-q', 'origin', 'v1.0.0');
  const res = r.run();
  assert.equal(res.status, 1);
  assert.match(res.stderr, /holds version 1\.0\.1/);
});

test('refuses a tag that is not on main', () => {
  const r = repo();
  r.git('checkout', '-q', '--orphan', 'other'); r.git('commit', '-qm', 'two'); r.git('tag', '-f', 'v1.0.0');
  r.git('push', '-q', 'origin', 'v1.0.0');
  const res = r.run();
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not on origin\/main/);
});
