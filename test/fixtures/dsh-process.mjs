// One dsh process for the crash-protection tests, sharing a fake world's DSH_HOME.
//
//   node dsh-process.mjs <startup|entry|idle|die> '<createEnv overrides>'
//
// `startup` runs the manager's startup recovery; `entry` loads the plugin's real
// server entry against a minimal host. Either way it prints "ready" once recovery
// is done, then stays alive until the test ends it: a line "exit" on stdin is a
// clean shutdown, "crash" dies without one. For `entry`, two more end the way dsh
// does, disposing the plugin first: "fatal" is an uncaught error (exit 1),
// "interrupt" is Ctrl-C (exit 130).
//
// `die` is a plugin killing dsh while startup recovery runs: the process exits the
// first time recovery lets anything else run.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEnv } from '../../lib/env.js';
import { createManager } from '../../lib/actions.js';

const [mode, json] = process.argv.slice(2);
const over = JSON.parse(json);
let shutdown;

if (mode === 'die') {
  createManager(createEnv(over)).startup(() => {});
  process.exit(1);
}

if (mode === 'entry') {
  const { apply } = await import('../../lib/index.js');
  const disposers = [];
  const quiet = { warn() {}, error: (...a) => console.error(...a) };
  apply({ logger: () => quiet, get: () => undefined, effect: (f) => disposers.push(f()), webServer: { port: 1, register: () => () => {} } }, over);
  shutdown = () => { for (const d of disposers) d?.(); };
  const history = join(createEnv(over).root, 'logs', 'operations.jsonl');
  while (!(existsSync(history) && readFileSync(history, 'utf8').includes('startup recovery'))) await new Promise((r) => setTimeout(r, 25));
} else if (mode === 'idle') {
  shutdown = () => {}; // a running dsh that has not recorded anything
} else {
  const mgr = createManager(createEnv(over));
  await mgr.startup(() => {});
  shutdown = () => mgr.cleanExit();
}

process.stdin.on('data', (d) => {
  if (String(d).startsWith('exit')) { shutdown(); process.exit(0); }
  if (String(d).startsWith('crash')) process.exit(1);
  if (String(d).startsWith('fatal')) { shutdown(); process.exit(1); }
  if (String(d).startsWith('interrupt')) { shutdown(); process.exit(130); }
});
console.log('ready');
