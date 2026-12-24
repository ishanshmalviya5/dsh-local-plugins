// Ports for the browser suite. Each worker owns a block of them.
import net from 'node:net';
import { FORBIDDEN_PORT } from './guard.mjs';

// From a block's base: the dsh web under test, the fake model, and the other dsh
// webs the specs start beside it.
export const PORT_OFFSETS = [0, 1, 20, 21, 22, 40, 41, 42, 60, 61];
const BLOCK = 100;
const CLAIM = BLOCK - 1; // held by the run for as long as the block is its own
const FIRST_BASE = 3100; // above the real dsh web
const LAST_BASE = 9900;

// Listen on a port; resolves to a function that lets it go, or null when it is taken.
export function listenOn(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
      .once('error', () => resolve(null))
      .once('listening', () => resolve(() => new Promise((done) => server.close(() => done()))))
      .listen(port, '127.0.0.1');
    server.unref();
  });
}

async function free(listen, port) {
  const release = await listen(port);
  await release?.();
  return Boolean(release);
}

// One base port per worker. DSH_BROWSER_PORT (`requested`) wins and is taken as
// it is. Otherwise free blocks are picked and claimed, so that two runs on one
// machine cannot pick the same one; `release` gives them up.
export async function claimPortBlocks(count, { requested, listen = listenOn } = {}) {
  if (requested !== undefined && requested !== '') {
    const first = Number(requested);
    const last = first + (count - 1) * BLOCK + Math.max(...PORT_OFFSETS);
    if (!/^\d+$/.test(requested) || first < 1024 || last > 65535) {
      throw new Error(`DSH_BROWSER_PORT must be a port from 1024 with room for ${count} workers, got "${requested}"`);
    }
    const bases = Array.from({ length: count }, (_, i) => first + i * BLOCK);
    if (bases.some((base) => PORT_OFFSETS.includes(FORBIDDEN_PORT - base))) {
      throw new Error(`DSH_BROWSER_PORT=${requested} would use port ${FORBIDDEN_PORT}: that is the real dsh web port`);
    }
    return { bases, release: async () => {} };
  }
  const bases = [];
  const claims = [];
  const release = async () => { for (const done of claims.splice(0)) await done(); };
  for (let base = FIRST_BASE; bases.length < count && base <= LAST_BASE; base += BLOCK) {
    const claim = await listen(base + CLAIM);
    if (!claim) continue;
    let usable = true;
    for (const offset of PORT_OFFSETS) usable &&= await free(listen, base + offset);
    if (usable) { bases.push(base); claims.push(claim); } else await claim();
  }
  if (bases.length < count) {
    await release();
    throw new Error(`no ${count} free port blocks between ${FIRST_BASE} and ${LAST_BASE}; set DSH_BROWSER_PORT`);
  }
  return { bases, release };
}
