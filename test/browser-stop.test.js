// The browser runner stops a dsh web before it deletes that dsh's folder
// (test/browser/stop.mjs). No browser, no dsh, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { stopGroup } from './browser/stop.mjs';

const groupAlive = (pid) => { try { process.kill(-pid, 0); return true; } catch { return false; } };

// A detached process that announces itself, then handles SIGTERM as `onTerm` says.
async function start(onTerm) {
  const child = spawn(process.execPath, ['-e', `process.on('SIGTERM', () => { ${onTerm} }); setInterval(() => {}, 1000); console.log('up')`],
    { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((resolve) => child.stdout.once('data', resolve));
  return child;
}

test('stopGroup returns only once a slow-to-exit process is gone', async () => {
  const child = await start('setTimeout(() => process.exit(0), 700)');
  await stopGroup(child);
  assert.equal(groupAlive(child.pid), false);
});

test('stopGroup kills a process that ignores SIGTERM', async () => {
  const child = await start('');
  await stopGroup(child, { graceMs: 300 });
  assert.equal(groupAlive(child.pid), false);
});
