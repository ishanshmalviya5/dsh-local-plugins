// One dsh process for the crash-protection tests, sharing a fake world's DSH_HOME.
//
//   node dsh-process.mjs <startup|entry> '<createEnv overrides>'
//
// `startup` runs the manager's startup recovery; `entry` loads the plugin's real
// server entry against a minimal host. Either way it prints "ready" once recovery
// is done, then stays alive until the test ends it: a line "exit" on stdin is a
// clean shutdown, "crash" dies without one.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEnv } from '../../lib/env.js';
import { createManager } from '../../lib/actions.js';

const [mode, json] = process.argv.slice(2);
const over = JSON.parse(json);
let shutdown;

if (mode === 'entry') {
  const { apply } = await import('../../lib/index.js');
  const disposers = [];
  const quiet = { warn() {}, error: (...a) => console.error(...a) };
  apply({ logger: () => quiet, get: () => undefined, effect: (f) => disposers.push(f()), webServer: { port: 1, register: () => () => {} } }, over);
  shutdown = () => { for (const d of disposers) d?.(); };
  const history = join(createEnv(over).root, 'logs', 'operations.jsonl');
  while (!(existsSync(history) && readFileSync(history, 'utf8').includes('startup recovery'))) await new Promise((r) => setTimeout(r, 25));
} else {
  const mgr = createManager(createEnv(over));
  await mgr.startup(() => {});
  shutdown = () => mgr.cleanExit();
}

process.stdin.on('data', (d) => {
  if (String(d).startsWith('exit')) { shutdown(); process.exit(0); }
  if (String(d).startsWith('crash')) process.exit(1);
});
console.log('ready');
