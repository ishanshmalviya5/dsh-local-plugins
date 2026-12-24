#!/usr/bin/env node
// Build the release package from a pushed tag, never from the working tree.  It does not publish.
//   npm run release:pack -- v1.2.3 [out-dir]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [tag, out = '.'] = process.argv.slice(2);
const stop = (why) => { console.error(`release:pack: ${why}`); process.exit(1); };
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? '')) stop('usage: release:pack -- v<major.minor.patch> [out-dir]');
const git = (...a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (...a) => { try { return git(...a); } catch { return null; } };

const commit = tryGit('rev-parse', '--verify', `refs/tags/${tag}^{commit}`) ?? stop(`no local tag ${tag}`);
git('fetch', '--quiet', 'origin', 'main');
const remote = git('ls-remote', 'origin', `refs/tags/${tag}`, `refs/tags/${tag}^{}`).split('\n').filter(Boolean);
if (!remote.length) stop(`${tag} is not pushed to origin`);
if (remote.at(-1).split('\t')[0] !== commit) stop(`${tag} on origin is a different commit`);
if (tryGit('merge-base', '--is-ancestor', commit, 'FETCH_HEAD') === null) stop(`${tag} is not on origin/main`);

const work = mkdtempSync(join(tmpdir(), 'lpm-release-'));
try {
  const src = join(work, 'src'); const home = join(work, 'home');
  mkdirSync(src); mkdirSync(home);
  git('archive', '--format=tar', '-o', join(work, 'src.tar'), commit);
  execFileSync('tar', ['-xf', join(work, 'src.tar'), '-C', src]);
  const { name, version } = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'));
  if (`v${version}` !== tag) stop(`${tag} holds version ${version}`);
  const env = { ...process.env, DSH_HOME: join(home, '.dsh') };
  delete env.NODE_TEST_CONTEXT;
  // npm keeps the real HOME (its cache and login); the tagged tests isolate themselves.
  const npm = (...a) => execFileSync('npm', a, { cwd: src, env, stdio: 'inherit' });
  if (existsSync(join(src, 'package-lock.json'))) npm('ci', '--no-audit', '--no-fund');
  npm('run', 'check'); // lint, tests and the package's secret and personal-data scan
  const dest = resolve(out);
  mkdirSync(dest, { recursive: true });
  npm('pack', '--ignore-scripts', '--pack-destination', dest);
  const tgz = join(dest, `${name}-${version}.tgz`);
  console.log(`\n${tag} (${commit.slice(0, 12)}) -> ${tgz}\nshasum ${createHash('sha1').update(readFileSync(tgz)).digest('hex')}\nPublish by hand: npm publish ${tgz}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
