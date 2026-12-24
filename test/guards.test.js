import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));

test('npm test never runs against a real home', () => {
  assert.equal(process.env.HOME, process.env.LPM_TEST_HOME, 'test/isolate.mjs is not loaded');
});

// As a coding agent would run them: CLAUDECODE set, no dsh home given.
for (const [name, cmd, args] of [['undo.mjs', process.execPath, ['--list']], ['self-deploy.sh', 'bash', ['web']]]) {
  test(`${name} refuses an agent that has not said which dsh home`, () => {
    const home = mkdtempSync(join(tmpdir(), 'lpm-guard-'));
    const env = { ...process.env, HOME: home, CLAUDECODE: '1' };
    delete env.DSH_HOME;
    const r = spawnSync(cmd, [script(name), ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /DSH_HOME/);
    assert.equal(existsSync(join(home, '.dsh')), false);
  });
}
