// The emergency undo must be runnable when dsh is not, from a path the docs can name. A normal
// `dsh plugin add` puts this package somewhere under the profile's node_modules, so every start
// copies the script and the library it needs to <dsh home>/local-plugins/.undo.
import { cpSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..');

export const undoScript = (env) => join(env.root, '.undo', 'scripts', 'undo.mjs');

export function installUndo(env) {
  const target = join(env.root, '.undo');
  const staged = `${target}.tmp-${process.pid}`;
  mkdirSync(env.root, { recursive: true, mode: 0o700 });
  rmSync(staged, { recursive: true, force: true });
  try {
    cpSync(join(PACKAGE, 'lib'), join(staged, 'lib'), { recursive: true });
    cpSync(join(PACKAGE, 'scripts', 'undo.mjs'), join(staged, 'scripts', 'undo.mjs'));
    writeFileSync(join(staged, 'package.json'), '{ "type": "module" }\n');
    rmSync(target, { recursive: true, force: true });
    renameSync(staged, target);
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
}
