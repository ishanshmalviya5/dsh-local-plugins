// Run by the working manager, in its own process, on a new snapshot of itself before
// Apply switches to it: load it, start it in an empty dsh home, ask it for its state
// and load its client. Exits non-zero (with the reason on stderr) if any of that fails.
//   node self-check.mjs <snapshot> <empty dir>
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

const [snapshot, home] = process.argv.slice(2);
const profile = join(home, 'profiles', 'web');
mkdirSync(profile, { recursive: true });
writeFileSync(join(profile, 'package.json'), '{}\n');

/** Accepts any use, so a newer release may use more of dsh than this one knows about. */
const anything = (known = {}) => new Proxy(function stub() {}, {
  get: (_, key) => (Object.hasOwn(known, key) ? known[key] : key === 'then' ? undefined : key === Symbol.toPrimitive ? () => '' : anything()),
  apply: () => anything(),
  construct: () => anything(),
});

const pkg = JSON.parse(readFileSync(join(snapshot, 'package.json'), 'utf8'));
const host = await import(pathToFileURL(join(snapshot, pkg.main)).href);
assert.equal(host.name, pkg.name);
let handler;
host.apply(anything({
  get: () => undefined,
  logger: undefined,
  effect: (fn) => { fn(); },
  webServer: anything({ port: 0, register: (route) => { handler = route.handler; return () => {}; } }),
}), { dshHome: home, profile: 'web' });
assert.ok(handler, 'it serves no API route');

const request = Object.assign(Readable.from([Buffer.from('{}')]), { method: 'POST', url: '/local-plugins-api/state', headers: { 'content-type': 'application/json' } });
let status;
const body = await new Promise((resolve) => handler(request, { writeHead: (s) => { status = s; }, end: resolve }, {}));
assert.equal(status, 200, `its state request failed: ${body}`);

let client;
globalThis.window = { __ModuleLoader__: { load: (m) => { client = m.factory(() => anything()); } } };
await import(pathToFileURL(join(snapshot, 'client', 'client.js')).href);
assert.equal(typeof client?.apply, 'function', 'its client did not load');
process.exit(0);
