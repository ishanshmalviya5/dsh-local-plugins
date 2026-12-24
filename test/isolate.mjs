// Loaded by `npm test` before any test file (node --import): HOME and DSH_HOME point at a
// throwaway directory, so a test that forgets to set them cannot reach a real dsh.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LPM_TEST_HOME) {
  const home = mkdtempSync(join(tmpdir(), 'lpm-home-'));
  process.env.LPM_TEST_HOME = home;
  process.env.HOME = home;
  process.env.DSH_HOME = join(home, '.dsh');
  process.on('exit', () => rmSync(home, { recursive: true, force: true }));
}
