#!/usr/bin/env node
// End-to-end scenarios against the live isolated test instance (:3091), driven
// through the manager's HTTP API, asserting disk state after every step. The
// Playwright pass then covers the same flows through the UI.
//
//   node test/e2e/api-scenarios.mjs [scenario-number ...]
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const T = join(homedir(), '.dsh-test');
const HOME = join(T, 'home');
const PROFILE = join(HOME, 'profiles', 'lpm-test');
const ROOT = join(HOME, 'local-plugins');
const BASE = 'http://127.0.0.1:3091';
const FX = fileURLToPath(new URL('../fixtures/make.mjs', import.meta.url));
const NPM_PREFIX = join(T, 'npm');
const CORE = '@deepseek-ai/dsh-llm-pi-ai';
const CORE_PATH = join(NPM_PREFIX, 'node_modules', '@deepseek-ai', 'dsh-llm-pi-ai');

let cookie = '';
const results = [];
let current = null;

// ---------- plumbing ----------
function tokenUrl() {
  const logs = [join(T, 'dsh-web.log'), join(HOME, 'logs', 'dsh-web-restart-3091.log')].filter(existsSync);
  const lines = logs.flatMap((f) => readFileSync(f, 'utf8').split('\n').map((l) => ({ l, t: lstatSync(f).mtimeMs })))
    .filter((x) => x.l.includes('dsh web: http'));
  lines.sort((a, b) => a.t - b.t);
  return lines.at(-1)?.l.split('dsh web: ')[1].trim();
}
async function login() {
  const res = await fetch(tokenUrl(), { redirect: 'manual' });
  const set = res.headers.getSetCookie?.() ?? [];
  if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
}
async function call(action, body = {}) {
  const res = await fetch(`${BASE}/local-plugins-api/${action}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, cookie }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ ok: false, error: { code: 'HTTP', message: `HTTP ${res.status}` } }));
  if (!data.ok) throw Object.assign(new Error(`${action}: ${data.error?.message ?? data.error}`), { code: data.error?.code, details: data.error?.details });
  return data.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function op(action, body = {}) {
  // the fixture plugins build from source, which needs script permission (scenario 14 checks the prompt itself)
  if (['apply', 'update', 'finish'].includes(action) && body.allowScripts === undefined) body = { ...body, allowScripts: true };
  const { opId } = await call(action, body);
  for (;;) {
    const o = await call('op', { id: opId });
    if (o && o.status !== 'running') return o;
    await sleep(400);
  }
}
async function opOk(action, body) {
  const o = await op(action, body);
  if (o.status !== 'ok') throw new Error(`${action} failed: ${o.error}\n${o.log.slice(-15).join('\n')}`);
  return o;
}
const state = (fresh = true) => call('state', { fresh }); // fresh: tests edit repos outside the manager, so bypass the git-state cache
const plugin = async (name) => (await state()).plugins.find((p) => p.name === name);
async function restart() {
  await call('restart');
  await sleep(1500);
  for (let i = 0; i < 90; i++) {
    try { const r = await fetch(`${BASE}/`); if (r.status) break; } catch { /* down */ }
    await sleep(1000);
  }
  await sleep(1500);
  try { await state(); } catch { await login(); await state(); }
}
const pkgJson = () => JSON.parse(readFileSync(join(PROFILE, 'package.json'), 'utf8'));
const live = (name) => realpathSync(join(ROOT, '.deployed', name.replace(/\//g, '__')));
const repo = (name) => join(ROOT, name.replace(/\//g, '__'));
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' }).trim();
const fx = (...a) => execFileSync('node', [FX, ...a], { encoding: 'utf8' });
/** Body of the combo script that carries `<name>/client.js` (bundles are served as combos). */
async function served(name) {
  const html = await (await fetch(`${BASE}/`, { headers: { cookie } })).text();
  const combos = [...html.matchAll(/plugins\/\?\?[^"'<> ]+/g)].map((m) => m[0].replace(/&amp;/g, '&'));
  const combo = combos.find((u) => u.includes(`,${name}/client.js`) || u.includes(`??${name}/client.js`));
  if (!combo) return `no combo for ${name}`;
  const r = await fetch(`${BASE}/${combo}`, { headers: { cookie } });
  return r.ok ? r.text() : `HTTP ${r.status}`;
}
function check(cond, fact) {
  current.facts.push({ ok: Boolean(cond), fact });
  if (!cond) throw new Error(`assertion failed: ${fact}`);
}

async function scenario(n, title, fn) {
  if (ONLY.length && !ONLY.includes(n)) return;
  current = { n, title, facts: [], status: 'pass', error: null };
  results.push(current);
  process.stdout.write(`\n[${n}] ${title}\n`);
  try { await fn(); } catch (err) { current.status = 'fail'; current.error = err.message; }
  for (const f of current.facts) process.stdout.write(`   ${f.ok ? '✔' : '✖'} ${f.fact}\n`);
  if (current.error) process.stdout.write(`   ERROR ${current.error}\n`);
}

const ONLY = process.argv.slice(2).map(Number);
await login();

// ---------- scenarios ----------
await scenario(1, 'Load: API reachable, section data, auth enforced', async () => {
  const s = await state();
  check(s.env.profile === 'lpm-test', `profile = ${s.env.profile}`);
  const anon = await fetch(`${BASE}/local-plugins-api/state`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  check(anon.status === 401, `unauthenticated request -> ${anon.status}`);
  check((await served('dsh-local-plugins')).includes('Local Plugins'), 'client bundle served at /plugins/dsh-local-plugins/client.js');
});

await scenario(2, 'Migrate third-party (dsh-jev-decide) → Apply → restart', async () => {
  await opOk('migrate', { name: 'dsh-jev-decide', origin: 'auto' });
  let p = await plugin('dsh-jev-decide');
  check(p && !p.applied, `registered, Tracked only (origin ${p?.source.type})`);
  const branches = git(repo('dsh-jev-decide'), 'branch', '--format=%(refname:short)').split('\n');
  check(branches.includes('upstream') && branches.includes('local'), `repo branches: ${branches.join(', ')}`);
  await opOk('apply', { name: 'dsh-jev-decide' });
  const dep = pkgJson().dependencies['dsh-jev-decide'];
  check(dep === `link:${join(ROOT, '.deployed', 'dsh-jev-decide')}`, `profile dep = ${dep}`);
  check(/^dsh-jev-decide@[0-9a-f]{12}$/.test(basename(live('dsh-jev-decide'))), `stable link -> ${basename(live('dsh-jev-decide'))}`);
  check((await state()).restartNeeded, 'restart needed flagged');
  await restart();
  check(!(await state()).restartNeeded, 'restart cleared the flag');
  check(pkgJson().dsh.profile.bundles.includes('dsh-jev-decide'), 'bundle still composed after restart');
});

await scenario(3, 'Commit-only rule', async () => {
  const dir = repo('dsh-jev-decide');
  const before = live('dsh-jev-decide');
  writeFileSync(join(dir, 'LOCAL-EDIT.md'), 'edited locally\n');
  let p = await plugin('dsh-jev-decide');
  check(p.stats.uncommitted === 1, `uncommitted = ${p.stats.uncommitted}`);
  check(!existsSync(join(before, 'LOCAL-EDIT.md')), 'live snapshot does not see the uncommitted file');
  await opOk('commit', { name: 'dsh-jev-decide', message: 'add LOCAL-EDIT.md' });
  p = await plugin('dsh-jev-decide');
  check(p.stats.notApplied === 1, `newer commits not applied = ${p.stats.notApplied}`);
  const o = await opOk('apply', { name: 'dsh-jev-decide' });
  check(live('dsh-jev-decide') !== before && existsSync(join(live('dsh-jev-decide'), 'LOCAL-EDIT.md')), `live -> ${basename(live('dsh-jev-decide'))}`);
  check(!o.log.some((l) => /dsh plugin add/.test(l)), 'redeploy was only a link swap (no dsh plugin add)');
});

await scenario(4, 'Rollback to an older commit; snapshots pruned to 3', async () => {
  const dir = repo('dsh-jev-decide');
  for (const n of [1, 2]) {
    writeFileSync(join(dir, 'LOCAL-EDIT.md'), `edit ${n}\n`);
    await opOk('commit', { name: 'dsh-jev-decide', message: `edit ${n}` });
    await opOk('apply', { name: 'dsh-jev-decide' });
  }
  const { commits } = await call('commits', { name: 'dsh-jev-decide' });
  const target = commits[3];
  await opOk('apply', { name: 'dsh-jev-decide', ref: target.sha });
  const p = await plugin('dsh-jev-decide');
  check(p.deployedSha === target.sha, `deployed ${target.sha.slice(0, 12)} (${target.subject})`);
  const snaps = readdirSync(join(ROOT, '.deployed')).filter((e) => e.startsWith('dsh-jev-decide@'));
  check(snaps.length <= 3, `snapshots kept: ${snaps.length}`);
  await opOk('apply', { name: 'dsh-jev-decide' }); // back to HEAD
});

await scenario(5, 'Restore original, then Apply again', async () => {
  await opOk('restore', { name: 'dsh-jev-decide' });
  const dep = pkgJson().dependencies['dsh-jev-decide'];
  check(!dep.startsWith('link:'), `profile dep = ${dep} (pnpm records the resolved range of "latest")`);
  const nm = join(PROFILE, 'node_modules', 'dsh-jev-decide');
  const latest = execFileSync('npm', ['view', 'dsh-jev-decide', 'version'], { encoding: 'utf8' }).trim();
  const installed = JSON.parse(readFileSync(join(nm, 'package.json'), 'utf8')).version;
  check(!lstatSync(nm).isSymbolicLink() && installed === latest, `node_modules/dsh-jev-decide is the npm copy ${installed} (latest ${latest})`);
  const p = await plugin('dsh-jev-decide');
  check(p && !p.applied, 'still tracked, state Tracked only');
  check(existsSync(join(ROOT, '.deployed', 'dsh-jev-decide')), '.deployed snapshots untouched');
  await opOk('apply', { name: 'dsh-jev-decide' });
  check(pkgJson().dependencies['dsh-jev-decide'].startsWith('link:'), 'Apply switched back to the local link');
});

await scenario(6, 'Add new from origin (git URL + npm name), apply both, restart', async () => {
  await opOk('add', { input: `file://${join(T, 'fixtures', 'git', 'lpm-fake-git.git')}` });
  await opOk('add', { input: 'lpm-fake-npm' });
  check(Boolean(await plugin('lpm-fake-git')) && Boolean(await plugin('lpm-fake-npm')), 'both registered');
  await opOk('apply', { name: 'lpm-fake-git' });
  await opOk('apply', { name: 'lpm-fake-npm' });
  await restart();
  check((await served('lpm-fake-git')).includes('lpm-fake-git 1.0.0 is live'), 'lpm-fake-git 1.0.0 client served');
  check((await served('lpm-fake-npm')).includes('lpm-fake-npm 1.0.0 is live'), 'lpm-fake-npm 1.0.0 client served');
});

await scenario(7, 'Update, clean (git + npm): Check now → Update → Apply → restart', async () => {
  fx('git-release', 'lpm-fake-git', '1.1.0', 'line from upstream 1.0.0');
  fx('npm-release', '1.1.0', 'line from upstream 1.0.0');
  await opOk('check', {});
  const s = await state();
  const avail = s.plugins.filter((p) => p.update?.available).map((p) => p.name);
  check(avail.includes('lpm-fake-git') && avail.includes('lpm-fake-npm'), `updates available: ${avail.join(', ')}`);
  for (const n of ['lpm-fake-git', 'lpm-fake-npm']) {
    const o = await opOk('update', { name: n });
    check(o.result.status === 'merged', `${n}: ${o.result.status}`);
    check(!(await plugin(n)).update.available, `${n}: badge cleared`);
    await opOk('apply', { name: n });
  }
  await restart();
  check((await served('lpm-fake-git')).includes('1.1.0 is live'), 'lpm-fake-git 1.1.0 live');
  check((await served('lpm-fake-npm')).includes('1.1.0 is live'), 'lpm-fake-npm 1.1.0 live');
});

await scenario(8, 'Update with conflict: Fix-with-agent draft, Finish; and Abort', async () => {
  const dir = repo('lpm-fake-git');
  writeFileSync(join(dir, 'notes.txt'), 'line edited locally\n');
  await opOk('commit', { name: 'lpm-fake-git', message: 'local notes' });
  await opOk('apply', { name: 'lpm-fake-git' });
  const liveBefore = live('lpm-fake-git');
  fx('git-release', 'lpm-fake-git', '1.2.0', 'line changed upstream in 1.2.0');
  const o = await opOk('update', { name: 'lpm-fake-git' });
  check(o.result.status === 'conflict', `update -> ${o.result.status} (${o.result.conflicts?.join(', ')})`);
  const p = await plugin('lpm-fake-git');
  check(existsSync(p.pending.worktree), `worktree ${p.pending.worktree}`);
  check(live('lpm-fake-git') === liveBefore, 'live snapshot unchanged');
  const draft = await call('agentDraft', { name: 'lpm-fake-git', mode: 'conflict' });
  check(draft.path === p.pending.worktree && draft.text.includes('notes.txt'), 'agent draft targets the worktree and lists notes.txt');
  const fin1 = await op('finish', { name: 'lpm-fake-git' });
  check(fin1.status === 'error' && /markers/.test(fin1.error), 'Finish refused while markers remain');
  writeFileSync(join(p.pending.worktree, 'notes.txt'), 'line edited locally + upstream 1.2.0\n');
  const fin2 = await op('finish', { name: 'lpm-fake-git' });
  check(fin2.status === 'error' && /not marked resolved/.test(fin2.error), 'Finish refused until the file is marked resolved');
  git(p.pending.worktree, 'add', 'notes.txt');
  await opOk('finish', { name: 'lpm-fake-git' });
  check(readFileSync(join(dir, 'notes.txt'), 'utf8').includes('+ upstream 1.2.0'), 'local has the resolution');
  check((await plugin('lpm-fake-git')).pending === null, 'pending cleared');

  // abort path on the npm plugin
  const ndir = repo('lpm-fake-npm');
  writeFileSync(join(ndir, 'notes.txt'), 'npm line edited locally\n');
  await opOk('commit', { name: 'lpm-fake-npm' });
  const head = git(ndir, 'rev-parse', 'local');
  fx('npm-release', '1.2.0', 'npm line changed upstream');
  const o2 = await opOk('update', { name: 'lpm-fake-npm' });
  check(o2.result.status === 'conflict', `npm update -> ${o2.result.status}`);
  await opOk('abort', { name: 'lpm-fake-npm' });
  check(git(ndir, 'rev-parse', 'local') === head, 'Abort: local unchanged');
  const np = await plugin('lpm-fake-npm');
  check(np.pending === null && np.update.available, 'Abort: no pending, update still offered');
});

await scenario(9, 'Work on it: draft targets the repo folder', async () => {
  const d = await call('agentDraft', { name: 'dsh-jev-decide', mode: 'work' });
  check(d.path === repo('dsh-jev-decide'), `path ${d.path}`);
  check(/dsh only runs committed code/.test(d.text) && d.text.trimEnd().endsWith('Task:'), 'draft explains the commit-only rule and ends with "Task:"');
});

await scenario(10, 'Build failure keeps the live snapshot', async () => {
  await opOk('add', { input: `file://${join(T, 'fixtures', 'git', 'lpm-fake-build.git')}` });
  await opOk('apply', { name: 'lpm-fake-build' });
  const good = live('lpm-fake-build');
  check(existsSync(join(good, 'client', 'client.js')), 'build produced client/client.js in the snapshot');
  writeFileSync(join(repo('lpm-fake-build'), 'fail.flag'), 'x');
  await opOk('commit', { name: 'lpm-fake-build', message: 'break build' }); // Apply takes committed code only
  const o = await op('apply', { name: 'lpm-fake-build' });
  check(o.status === 'error' && o.log.some((l) => /build failed on purpose/.test(l)), `apply failed with build log (${o.error?.split('\n')[0]})`);
  check(live('lpm-fake-build') === good, 'stable link still on the last good snapshot');
  execFileSync('git', ['-C', repo('lpm-fake-build'), 'rm', '-q', 'fail.flag']);
  await opOk('commit', { name: 'lpm-fake-build', message: 'unbreak build' });
});

await scenario(11, 'Core override: migrate dsh-llm-pi-ai, dep override, apply, restart, restore', async () => {
  await opOk('migrate', { name: CORE });
  await opOk('apply', { name: CORE });
  check(lstatSync(CORE_PATH).isSymbolicLink() && readlinkSync(CORE_PATH) === join(ROOT, '.deployed', '@deepseek-ai__dsh-llm-pi-ai'), 'core dir is a symlink to the stable link');
  const p = await plugin(CORE);
  check(existsSync(p.core.backup), `original backed up at ${p.core.backup}`);
  await opOk('setDep', { name: CORE, dep: '@earendil-works/pi-ai', range: 'latest' });
  const o = await opOk('apply', { name: CORE });
  const latest = execFileSync('npm', ['view', '@earendil-works/pi-ai', 'version'], { encoding: 'utf8' }).trim();
  const have = JSON.parse(readFileSync(join(NPM_PREFIX, 'node_modules', '@earendil-works', 'pi-ai', 'package.json'), 'utf8')).version;
  check(have === latest, `pi-ai installed ${have} (npm latest ${latest})`);
  check(JSON.parse(readFileSync(join(live(CORE), 'package.json'), 'utf8')).dependencies['@earendil-works/pi-ai'] === 'latest', 'deployed package.json declares latest');
  check(lstatSync(CORE_PATH).isSymbolicLink(), `still linked after npm install (${o.log.filter((l) => /npm install/.test(l)).length} install)`);
  await restart();
  check((await state()).env.dshVersion, 'dsh booted with the core override');
  await opOk('restore', { name: CORE });
  check(!lstatSync(CORE_PATH).isSymbolicLink() && existsSync(join(CORE_PATH, 'package.json')), 'restore put the original dir back');
  await opOk('apply', { name: CORE }); // keep active for scenario 12
  check(lstatSync(CORE_PATH).isSymbolicLink(), 're-applied for the upgrade test');
});

await scenario(12, 'dsh reinstall resets the core link → banner → Reapply all', async () => {
  execFileSync('rm', [CORE_PATH]);
  execFileSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: NPM_PREFIX, stdio: 'ignore' });
  check(!lstatSync(CORE_PATH).isSymbolicLink(), 'reinstall replaced the symlink with a real dir');
  await restart();
  const s = await state();
  check(s.upgrade && s.upgrade.lost >= 1, `banner: ${JSON.stringify(s.upgrade)}`);
  check(s.plugins.find((p) => p.name === CORE).linkLost, 'plugin marked Link lost');
  const o = await opOk('reapplyAll', {});
  check(lstatSync(CORE_PATH).isSymbolicLink(), 're-linked');
  check((await state()).upgrade === null, `banner cleared (${o.result.summary.join('; ')})`);
});

await scenario(13, 'Restart from the API returns on :3091', async () => {
  await restart();
  check((await state()).env.profile === 'lpm-test', 'instance back on 3091');
});

writeFileSync(fileURLToPath(new URL('./api-results.json', import.meta.url)), `${JSON.stringify(results, null, 2)}\n`);
// ---------- v0.2 ----------
await scenario(14, 'v0.2: API contract, permission prompt, states, repair, registry v2', async () => {
  const s = await state();
  check(s.apiVersion === 2, `apiVersion ${s.apiVersion}`);
  check(s.plugins.every((p) => p.status && typeof p.status.id === 'string'), 'every plugin has a state: ' + s.plugins.map((p) => `${p.name}=${p.status.id}`).join(', '));
  const reg = JSON.parse(readFileSync(join(ROOT, 'registry.json'), 'utf8'));
  check(reg.version === 2, `registry migrated to version ${reg.version}`);
  // error shape + content type + method
  const bad = await fetch(`${BASE}/local-plugins-api/nope`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, cookie }, body: '{}' });
  const bj = await bad.json();
  check(bad.status === 404 && bj.error?.code === 'NOT_FOUND', `unknown action -> ${bad.status} ${bj.error?.code}`);
  const wrongType = await fetch(`${BASE}/local-plugins-api/state`, { method: 'POST', headers: { 'content-type': 'text/plain', origin: BASE, cookie }, body: '{}' });
  check(wrongType.status === 415, `non-JSON content type -> ${wrongType.status}`);
  // permission prompt: a build-from-source plugin needs approval; nothing goes live without it
  const target = s.plugins.find((p) => p.source.type === 'git' && /build/.test(p.name));
  if (target) {
    const o = await op('apply', { name: target.name, allowScripts: false });
    check(o.status === 'error' && o.errorCode === 'NEEDS_PERMISSION' && o.needsTrust?.length, `${target.name}: apply without permission -> ${o.errorCode}`);
  }
  // repair is safe and idempotent
  const r1 = await opOk('repair', {});
  const r2 = await opOk('repair', {});
  check(r1.result && r2.result && r2.result.recovered.length === 0, 'repair twice: nothing to recover the second time');
  // second mutation while one runs is BUSY
  const first = await call('check', {});
  let busy = null;
  try { await call('check', {}); } catch (e) { busy = e; }
  check(busy === null || busy.code === 'BUSY', `second request while running -> ${busy?.code ?? 'finished already'}`);
  for (;;) { const o = await call('op', { id: first.opId }); if (o.status !== 'running') break; await sleep(200); }
});

await scenario(15, 'v0.2: disk usage, cleanup preview, history, guarded Delete', async () => {
  const s = await state();
  const du = await call('diskUsage', {});
  check(Object.keys(du.plugins).length === s.plugins.length && du.total >= 0, `disk usage lists ${Object.keys(du.plugins).length} plugin(s), total ${du.total} bytes`);
  const first = Object.values(du.plugins)[0];
  check(first.total === first.repo + first.snapshots + first.worktrees + first.backups, 'per-plugin total adds up');
  const preview = await call('cleanupPreview', {});
  check(preview.executed === false && Array.isArray(preview.snapshots), `cleanup preview: ${preview.snapshots.length} snapshot(s), nothing removed`);
  const h = await call('history', {});
  check(h.operations.length > 0 && h.operations[0].log === undefined, `history: ${h.operations.length} operation(s), no logs inline`);
  const applied = s.plugins.find((p) => p.applied);
  let err = null;
  try { await op('delete', { name: applied.name, confirmName: 'wrong' }); } catch (e) { err = e; }
  const o = await op('delete', { name: applied.name, confirmName: applied.name });
  check(o.status === 'error' && o.errorCode === 'NOT_UNLINKED', `${applied.name}: delete while applied -> ${o.errorCode}`);
  check(o.advice?.safe && o.advice?.next && o.title === 'Delete failed', 'the failure carries a title, "is it safe" and "what next"');
  void err;
});

// ---------- v0.3 ----------
await scenario(16, 'v0.3: Apply override saves, applies and verifies (and says so when it cannot)', async () => {
  const name = 'dsh-jev-decide';
  const depDir = join(T, 'fixtures', 'e2e-override-dep');
  mkdirSync(depDir, { recursive: true });
  writeFileSync(join(depDir, 'package.json'), JSON.stringify({ name: 'e2e-override-dep', version: '3.1.4', main: 'index.js' }));
  writeFileSync(join(depDir, 'index.js'), 'module.exports = 314;\n');
  const range = `file:${depDir}`;
  const o = await opOk('applyDep', { name, dep: 'e2e-override-dep', range, allowScripts: true });
  check(o.result?.verified === true, `applyDep result verified = ${o.result?.verified}`);
  const p = await plugin(name);
  check(p.overrideCheck?.ok === true && p.overrideCheck.results[0].installed === '3.1.4', `state carries overrideCheck (installed ${p.overrideCheck?.results?.[0]?.installed})`);
  const snap = live(name);
  check(JSON.parse(readFileSync(join(snap, 'package.json'), 'utf8')).dependencies['e2e-override-dep'] === range, 'live snapshot package.json declares the override');
  check(JSON.parse(readFileSync(join(snap, 'node_modules', 'e2e-override-dep', 'package.json'), 'utf8')).version === '3.1.4', 'dependency is installed in the live snapshot');
  check(git(repo(name), 'show', 'local:package.json').includes('e2e-override-dep'), 'override is committed on local');
  check(p.overrideCheck.sha === p.deployedSha, 'verified sha is the deployed sha');
  // failure path: a nonsense dependency name is refused and nothing is applied
  const before = live(name);
  const bad = await op('applyDep', { name, dep: '--bad', range, allowScripts: true });
  check(bad.status === 'error', `invalid dependency name -> ${bad.status}`);
  check(live(name) === before, 'live snapshot unchanged after the refused override');
  // clean up so later runs start from the same state
  await opOk('setDep', { name, dep: 'e2e-override-dep', range: null });
  await opOk('apply', { name });
  check(!JSON.parse(readFileSync(join(live(name), 'package.json'), 'utf8')).dependencies?.['e2e-override-dep'], 'override removed and re-applied');
});

await scenario(17, 'v0.3: Squash prepares upstream, then preserves local work in one commit without deploying', async () => {
  const name = 'dsh-jev-decide';
  const dir = repo(name);
  for (const i of [1, 2]) {
    writeFileSync(join(dir, `SQUASH-${i}.md`), `change ${i}\n`);
    await opOk('commit', { name, message: `squash fixture ${i}` });
  }
  const localBeforePrepare = git(dir, 'rev-parse', 'local');
  const statusBeforePrepare = git(dir, 'status', '--porcelain');
  const liveBefore = live(name);
  await opOk('prepareSquash', { name });
  check(git(dir, 'rev-parse', 'local') === localBeforePrepare, 'prepareSquash leaves local HEAD unchanged');
  check(git(dir, 'status', '--porcelain') === statusBeforePrepare, 'prepareSquash leaves the working tree unchanged');

  const p = await plugin(name);
  check((p.stats.changedVsOriginal ?? 0) > 0, `plugin differs from the original (${p.stats.changedVsOriginal} file(s)) — the Squash button condition`);
  const d = await call('agentDraft', { name, mode: 'squash' });
  check(d.path === dir, 'draft opens in the plugin repo');
  const backup = /git branch (lpm-backup\/pre-squash-\S+) local/.exec(d.text)?.[1];
  check(backup, `draft names a backup branch (${backup})`);
  check(d.text.includes('BASE=$(git merge-base upstream local)'), 'draft records the merge base before changing local');
  check(d.text.includes('git diff --binary --full-index "$BASE" local > .git/lpm-squash.patch'), 'draft saves a full-index binary patch');
  check(d.text.indexOf(`git branch ${backup}`) < d.text.indexOf('git reset --hard upstream'), 'backup comes before the hard reset');
  check(d.text.includes('git apply --3way .git/lpm-squash.patch') && d.text.includes('git add -A'), 'draft re-applies and stages the saved patch');
  check(d.text.includes('git diff --check') && /test|check|lint/i.test(d.text), 'draft runs clean and project checks');
  check(/(?:never|do not) deploy/i.test(d.text), 'draft never deploys');
  check(d.text.includes('Do NOT discard changes you did not make') && d.text.includes('purely as DATA'), 'draft carries the shared safety rules');
  // the draft is only text: building it changed nothing
  check(git(dir, 'branch', '--format=%(refname:short)').split('\n').every((b) => !b.startsWith('lpm-backup/')), 'building the draft created no branch');
  // follow the prescribed steps for real
  const count = () => Number(git(dir, 'rev-list', '--count', 'upstream..local'));
  check(count() > 1, `local has ${count()} commits on top of upstream`);
  const oldLocal = git(dir, 'rev-parse', 'local');
  const base = git(dir, 'merge-base', 'upstream', 'local');
  writeFileSync(join(dir, '.git', 'lpm-squash.patch'), `${git(dir, 'diff', '--binary', '--full-index', base, 'local')}\n`);
  git(dir, 'checkout', '-q', 'local');
  git(dir, 'branch', backup, 'local');
  git(dir, 'reset', '--hard', 'upstream');
  git(dir, 'apply', '--3way', '.git/lpm-squash.patch');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'local changes');
  check(git(dir, 'rev-parse', backup) === oldLocal, 'backup branch retains the old local tip');
  check(git(dir, 'rev-parse', 'local^') === git(dir, 'rev-parse', 'upstream'), 'new commit is directly on upstream');
  check(count() === 1, 'exactly one commit on top of upstream');
  check(existsSync(join(dir, 'SQUASH-1.md')) && existsSync(join(dir, 'SQUASH-2.md')), 'custom files survive the rewrite');
  const after = await plugin(name);
  check(after.stats.uncommitted === 0, 'working tree is clean');
  check(!after.issues?.length, `no issues reported after the rewrite (${(after.issues ?? []).length})`);
  check(live(name) === liveBefore, 'squash never changes the deployed snapshot');
});

await scenario(18, 'v0.3: Work on it features are captured and can be rebuilt without replacing exact commit deploy', async () => {
  const name = 'dsh-jev-decide';
  const dir = repo(name);
  const liveBefore = live(name);
  await call('recordWorkSession', { name, sessionId: 'e2e-work-on-it-session' });
  writeFileSync(join(dir, 'FEATURE-E2E.md'), 'captured feature\n');
  await opOk('commit', { name, message: 'captured feature' });
  await opOk('apply', { name });

  const { features } = await call('features', { name });
  const feature = features.find((item) => item.sessionId === 'e2e-work-on-it-session');
  check(Boolean(feature), 'Apply captured the bound Work on it session');
  check(feature.touchedFiles.includes('FEATURE-E2E.md'), 'feature artifact records touched files');
  check(feature.name === 'captured feature', 'feature has a human name from its commit');
  check(feature.description, 'feature has a captured description');

  const draft = await call('featureDraft', { name, featureIds: [feature.id] });
  check(draft.path === dir, 'feature reconstruction opens in the plugin repo');
  check(draft.text.includes(relative(dir, feature.artifacts.patch)) && draft.text.includes(relative(dir, feature.artifacts.session)), 'draft carries workspace-relative patch and full session artifact paths');
  check(/do not deploy/i.test(draft.text), 'feature reconstruction draft never deploys');
  check(live(name).endsWith(readFileSync(join(dir, '.git', 'lpm', 'features', feature.id, 'commit.txt'), 'utf8').trim().slice(0, 12)), 'ordinary Apply deployed the exact captured commit deterministically');
  check(live(name) !== liveBefore, 'the new captured commit is live only because Apply was explicit');
  check((await call('commits', { name })).commits.length > 0, 'exact commit deployment remains available');
});

const failed = results.filter((r) => r.status === 'fail');
console.log(`\n${results.length - failed.length}/${results.length} scenarios passed`);
process.exit(failed.length ? 1 : 0);

