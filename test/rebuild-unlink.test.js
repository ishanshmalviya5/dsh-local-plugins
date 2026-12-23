// After a registry rebuild, Unlink goes back to the real original, or refuses:
// it never installs whatever npm happens to hold under the plugin's name.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeWorld, makeGitOrigin, g } from './helpers.js';

let w;
beforeEach(() => { w = makeWorld(); });
afterEach(() => { w.cleanup(); });

const NAME = 'lpm-only-git';
const json = (p) => JSON.parse(w.read(p));
const spec = () => json(join(w.profileDir, 'package.json')).dependencies[NAME];
const cli = () => (existsSync(join(w.profileDir, 'cli.log')) ? w.read(join(w.profileDir, 'cli.log')) : '');

/** A plugin added from git, applied, whose registry is then damaged and rebuilt. */
async function rebuilt({ beforeRebuild = () => {} } = {}) {
  const origin = makeGitOrigin(w.base, NAME, { build: '' });
  await w.mgr.addNew({ input: origin.url }, w.log);
  await w.mgr.apply({ name: NAME }, w.log);
  beforeRebuild(w.env.repoDir(NAME));
  writeFileSync(w.env.registryFile, '{broken');
  await w.mgr.repair(w.log);
  return origin;
}

test('Unlink after a registry rebuild installs the git spec the plugin was added with', async () => {
  const origin = await rebuilt();
  await w.mgr.restore({ name: NAME }, w.log);
  assert.equal(spec(), `git+${origin.url}`);
});

test('Unlink refuses, installing nothing, when the original spec of a git plugin cannot be recovered', async () => {
  // a repo from an earlier release has no record of it
  await rebuilt({ beforeRebuild: (repo) => g(repo, 'config', '--unset', 'lpm.originalSpec') });
  const before = cli();
  await assert.rejects(w.mgr.restore({ name: NAME }, w.log), /dsh plugin --profile web add .*Nothing was changed/s);
  assert.equal(cli(), before);
  assert.match(spec(), /^link:/);
});
