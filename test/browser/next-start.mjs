// What the specs about "the next start of dsh" share: apply a plugin through the API,
// then start another `dsh web` on the same home.
import { expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.DSH_BROWSER_HOME;
const dshBin = process.env.DSH_BROWSER_DSH_BIN;
export const registryFile = () => join(home, 'local-plugins', 'registry.json');
export const registry = () => JSON.parse(readFileSync(registryFile(), 'utf8'));

/** What a start on another dsh version sees: the registry remembers the older one. */
export function recordOlderDsh() {
  const r = registry();
  r.dshVersion = '0.0.0-older';
  writeFileSync(registryFile(), JSON.stringify(r));
}

export const api = (page, action, body = {}) => page.evaluate(async ([a, b]) => {
  const res = await fetch(`/local-plugins-api/${a}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const data = await res.json();
  if (!data.ok) throw new Error(`${a}: ${data.error?.message}`);
  return data.value;
}, [action, body]);

export async function op(page, action, body) {
  const { opId } = await api(page, action, body);
  let done;
  await expect.poll(async () => (done = await api(page, 'op', { id: opId })).status, { timeout: 90_000 }).not.toBe('running');
  expect(done.status, `${action}: ${JSON.stringify(done.error ?? null)}`).not.toBe('error');
}

/** Migrate, commit one new file and apply, on the dsh the page shows. */
export async function applyMine(page, name) {
  await op(page, 'migrate', { name });
  writeFileSync(join(home, 'local-plugins', name.replace('/', '__'), 'LOCAL-EDIT.md'), 'my change\n');
  await op(page, 'commit', { name, message: 'add LOCAL-EDIT.md' });
  await op(page, 'apply', { name, allowScripts: true });
}

/** Resolves to the URL once its startup recovery has finished. Push the child to stop it. */
export async function startDsh(children, extraEnv = {}) {
  const port = Number(new URL(process.env.DSH_BROWSER_URL).port) + 20;
  const child = spawn(dshBin, ['--profile', 'lpm-test', '--port', String(port), '--no-open'], { env: { ...process.env, ...extraEnv }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let out = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
  await expect.poll(() => out.includes('dsh web: http'), { timeout: 60_000 }).toBe(true);
  return out.split('\n').find((l) => l.includes('dsh web: http')).split('dsh web: ')[1].trim();
}
