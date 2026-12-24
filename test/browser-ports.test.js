// Unit tests for the browser suite's ports (test/browser/ports.mjs): each worker
// gets its own block, and two runs on one machine never get the same one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { claimPortBlocks, listenOn, PORT_OFFSETS } from './browser/ports.mjs';

// A machine where the ports in `taken` are in use and claims hold until released.
function machine(taken = []) {
  const used = new Set(taken);
  return async (port) => {
    if (used.has(port)) return null;
    used.add(port);
    return async () => { used.delete(port); };
  };
}

test('each worker gets its own free block', async () => {
  const { bases } = await claimPortBlocks(3, { listen: machine() });
  assert.deepEqual(bases, [3100, 3200, 3300]);
});

test('a second run on the same machine gets other blocks, also before the first uses its ports', async () => {
  const listen = machine();
  const first = await claimPortBlocks(2, { listen });
  const second = await claimPortBlocks(2, { listen });
  assert.deepEqual(second.bases, [3300, 3400]);
  await first.release();
  assert.deepEqual((await claimPortBlocks(1, { listen })).bases, [3100]);
});

test('a block with any port a spec uses already taken is passed over', async () => {
  assert.ok(PORT_OFFSETS.includes(61));
  const { bases } = await claimPortBlocks(2, { listen: machine([3161, 3200]) });
  assert.deepEqual(bases, [3300, 3400]);
});

test('DSH_BROWSER_PORT wins: workers count up from it in blocks', async () => {
  const { bases } = await claimPortBlocks(3, { requested: '4000', listen: machine([4000]) });
  assert.deepEqual(bases, [4000, 4100, 4200]);
});

test('a port that would put any spec on 3080 is refused', async () => {
  for (const requested of ['3080', '3079', '3020', '2980']) {
    await assert.rejects(claimPortBlocks(2, { requested, listen: machine() }), /3080/, requested);
  }
});

test('DSH_BROWSER_PORT must be a port with room for every worker', async () => {
  for (const requested of ['abc', '0', '80', '65500']) {
    await assert.rejects(claimPortBlocks(2, { requested, listen: machine() }), /DSH_BROWSER_PORT/, requested);
  }
});

test('listenOn holds a real port until it is released', async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  assert.equal(await listenOn(port), null);
  await new Promise((resolve) => server.close(resolve));
  const release = await listenOn(port);
  assert.equal(await listenOn(port), null);
  await release();
  await (await listenOn(port))();
});
