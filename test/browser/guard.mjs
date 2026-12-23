// Isolation guard for the browser suite. Pure checks, no I/O: the runner calls
// this before it starts anything, so a bad port or dsh home stops the run.
import { resolve, sep } from 'node:path';

export const FORBIDDEN_PORT = 3080; // the real dsh web port

function inside(child, parent) {
  return child === parent || child.startsWith(parent + sep);
}

export function assertIsolated({ port, dshHome, realHome, tmpHome }) {
  if (Number(port) === FORBIDDEN_PORT) {
    throw new Error(`refusing port ${FORBIDDEN_PORT}: that is the real dsh web port`);
  }
  const dsh = resolve(dshHome);
  if (inside(dsh, resolve(realHome, '.dsh'))) {
    throw new Error(`refusing the real dsh home (${resolve(realHome, '.dsh')})`);
  }
  if (!inside(dsh, resolve(tmpHome))) {
    throw new Error('refusing a dsh home outside the temporary HOME');
  }
}
