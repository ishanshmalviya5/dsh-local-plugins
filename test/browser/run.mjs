#!/usr/bin/env node
// Browser suite runner: one command, a prepared dsh per supported version, a
// fresh copy of it for every spec file (own DSH_HOME and port), one Playwright
// run per file.
//
//   npm run test:browser              dsh 0.2.2-rc.5 and the latest published one
//   DSH_VERSION=0.3.0 npm run test:browser
//   DSH_BROWSER_REPEAT=10 npm run test:browser
//
// A failed run keeps its logs and dsh home, not the installs (over 1 GB per copy);
// DSH_BROWSER_KEEP=1 keeps everything.
// Everything lives under a fresh temporary HOME. The real ~/.dsh and port 3080
// are refused by test/browser/guard.mjs before anything starts.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { assertIsolated } from './guard.mjs';
import { assertNoReferences, copyPrepared } from './copies.mjs';
import { fakeModelEnv } from './fake-model.mjs';
import { repeatCount, versionsToTest } from './options.mjs';
import { stopGroup } from './stop.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HERE = join(REPO, 'test', 'browser');
const BASE_PORT = Number(process.env.DSH_BROWSER_PORT ?? 3092);
const PROFILE = 'lpm-test';
// Extra environment for one spec file's dsh web (fault injection, see lib/txn.js).
const SERVER_ENV = { 'failed-apply.spec.mjs': { LPM_FAIL_AT: 'linked' } };
// Spec files with agent sessions: their dsh web talks to the fake model the spec
// starts itself (fake-model.mjs), on the port after the dsh one.
const FAKE_MODEL_SPECS = new Set(['agent-session.spec.mjs', 'deploy-features.spec.mjs', 'feature-requests.spec.mjs', 'reapply-click.spec.mjs', 'reapply-self.spec.mjs']);
const MODEL_PORT = BASE_PORT + 1;
const realHome = homedir(); // read once, before HOME is replaced; used for the guard and the browser cache

const tmp = mkdtempSync(join(tmpdir(), 'dsh-browser-'));
const preparedDir = join(tmp, 'prepared');           // one prepared dsh (install + profile) per version
const runsDir = join(tmp, 'runs');                   // one copy per version and spec file
const baseEnv = { ...process.env, HOME: tmp };
delete baseEnv.DSH_HOME;
delete baseEnv.LPM_NPM_FIXTURES;
// No model credentials reach the test dsh, so its first-run dialogs are the same on every machine.
for (const name of Object.keys(baseEnv)) if (name.endsWith('_API_KEY')) delete baseEnv[name];
if (existsSync(join(realHome, '.npmrc'))) baseEnv.NPM_CONFIG_USERCONFIG = join(realHome, '.npmrc'); // registry settings only
baseEnv.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (platform() === 'darwin'
  ? join(realHome, 'Library', 'Caches', 'ms-playwright')
  : join(realHome, '.cache', 'ms-playwright'));
const keepAll = process.env.DSH_BROWSER_KEEP === '1';
const drop = (...path) => { if (!keepAll) rmSync(join(...path), { recursive: true, force: true }); };
const envFor = (home, extra = {}) => ({ ...baseEnv, DSH_HOME: home, ...extra });

const children = [];
const log = (msg) => console.log(`[browser] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function portInUse(p) {
  return new Promise((resolve) => {
    const s = net.createServer().once('error', () => resolve(true)).once('listening', () => s.close(() => resolve(false))).listen(p, '127.0.0.1');
  });
}

async function waitForLine(file, needle, ms) {
  for (let t = 0; t < ms / 500; t++) {
    if (existsSync(file)) {
      const line = readFileSync(file, 'utf8').split('\n').find((l) => l.includes(needle));
      if (line) return line;
    }
    await sleep(500);
  }
  throw new Error(`timed out waiting for "${needle}" in ${basename(file)}`);
}

function stopChild(child) {
  if (child && child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
  }
}

async function waitForPortFree(p) {
  for (let t = 0; t < 40; t++) { if (!(await portInUse(p))) return; await sleep(250); }
  throw new Error(`port ${p} did not free up after stopping dsh web`);
}

function run(cmd, args, { cwd = tmp, env = baseEnv, quiet = false } = {}) {
  const r = spawnSync(cmd, args, { env, cwd, stdio: quiet ? 'pipe' : 'inherit', encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${basename(cmd)} ${args.join(' ')} failed (exit ${r.status})`);
  return r.stdout;
}

// Start dsh web for one home on one port; resolves to the token URL (never printed).
async function startWeb(home, port, logFile, dshBin, extraEnv) {
  writeFileSync(logFile, '');
  const child = spawn(dshBin, ['--profile', PROFILE, '--port', String(port), '--no-open'],
    { cwd: dirname(home), env: envFor(home, extraEnv), detached: true, stdio: ['ignore', openSync(logFile, 'a'), openSync(logFile, 'a')] });
  children.push(child);
  const line = await waitForLine(logFile, 'dsh web: http', 60_000);
  return { child, url: line.split('dsh web: ')[1].trim() };
}

async function prepare(version) {
  const prepRoot = join(preparedDir, version, '.dsh-test');
  const npmDir = join(prepRoot, 'npm');
  const home = join(prepRoot, 'home');
  mkdirSync(npmDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  log(`preparing dsh ${version} (install and profile, once per run)`);
  writeFileSync(join(npmDir, 'package.json'), `${JSON.stringify({ name: 'dsh-browser-runtime', private: true, dependencies: { '@deepseek-ai/dsh': version } })}\n`);
  run('npm', ['install', '--no-fund', '--no-audit', '--loglevel=error'], { cwd: npmDir });
  run('npm', ['approve-scripts', '@deepseek-ai/dsh-subprocess-local', 'koffi', 'node-pty', '@google/genai', 'protobufjs'], { cwd: npmDir, quiet: true });
  run('npm', ['rebuild', '--loglevel=error'], { cwd: npmDir, quiet: true });
  const dshBin = join(npmDir, 'node_modules', '.bin', 'dsh');
  const logFile = join(prepRoot, 'prepare.log');
  const { child } = await (async () => {
    writeFileSync(logFile, '');
    const c = spawn(dshBin, ['--profile', PROFILE, '--from-default-profile', 'web', '--port', String(BASE_PORT), '--no-open'],
      { cwd: prepRoot, env: envFor(home), detached: true, stdio: ['ignore', openSync(logFile, 'a'), openSync(logFile, 'a')] });
    children.push(c);
    await waitForLine(logFile, 'dsh web:', 60_000);
    return { child: c };
  })();
  stopChild(child);
  await waitForPortFree(BASE_PORT);
  rmSync(logFile, { force: true });
  return { root: prepRoot, home };
}

function specFiles() {
  const only = process.env.DSH_BROWSER_SPECS?.split(',').map((s) => s.trim()).filter(Boolean);
  return readdirSync(HERE).filter((f) => f.endsWith('.spec.mjs') && (!only || only.includes(f))).sort();
}

async function runSpec(file, { index, version, prepared, attempt }) {
  const port = BASE_PORT; // runs are sequential, so they share one port
  if (await portInUse(port)) throw new Error(`port ${port} is already in use; set DSH_BROWSER_PORT to a free base port`);
  const runRoot = join(runsDir, String(index), '.dsh-test');
  const home = join(runRoot, 'home');
  const npmDir = join(runRoot, 'npm');
  const dshBin = join(npmDir, 'node_modules', '.bin', 'dsh');
  log(`${file}: copy ${index} of the prepared dsh ${version}, port ${port}`);
  const rewritten = copyPrepared(prepared.root, runRoot);
  log(`${file}: copy rebased (${rewritten} entries rewritten, no references left to the prepared dsh)`);
  assertIsolated({ port, dshHome: home, realHome, tmpHome: tmp });
  const fakeModel = FAKE_MODEL_SPECS.has(file);
  if (fakeModel) {
    assertIsolated({ port: MODEL_PORT, dshHome: home, realHome, tmpHome: tmp });
    if (await portInUse(MODEL_PORT)) throw new Error(`port ${MODEL_PORT} (fake model) is already in use; set DSH_BROWSER_PORT to a free base port`);
  }

  run(join(REPO, 'scripts', 'self-deploy.sh'), ['lpm-test', 'HEAD', dshBin], { cwd: REPO, env: envFor(home), quiet: true });
  const logFile = join(runsDir, String(index), 'dsh-web.log');
  const { child, url } = await startWeb(home, port, logFile, dshBin,
    { ...SERVER_ENV[file], ...(fakeModel ? fakeModelEnv(MODEL_PORT) : {}) });
  let status;
  try { // from here on, whatever fails must not leave this dsh holding the port
    const leftover = assertNoReferences(runRoot, prepared.root); // after deploy and start: still nothing points at the original
    if (leftover.length) throw new Error(`copy ${index} points at the prepared dsh after deploy:\n  ${leftover.join('\n  ')}`);
    log(`${file}: copy ${index} has no references to the prepared dsh`);
    const pw = spawnSync(join(REPO, 'node_modules', '.bin', 'playwright'),
      ['test', '-c', join(HERE, 'playwright.config.mjs'), '--retries=0', `--output=${join('playwright-results', version, file, String(attempt))}`, // one folder per run: Playwright empties its output folder
        join('test', 'browser', file)],
      { cwd: REPO, env: envFor(home, { DSH_BROWSER_URL: url, DSH_BROWSER_HOME: home, DSH_BROWSER_DSH_BIN: dshBin, DSH_BROWSER_DSH_VERSION: version, ...(fakeModel ? { DSH_BROWSER_MODEL_PORT: String(MODEL_PORT) } : {}) }), stdio: 'inherit' });
    status = pw.status ?? 1;
  } finally {
    await stopGroup(child); // nothing may still write into the copy when it is removed
    await waitForPortFree(port);
  }
  if (status === 0) rmSync(join(runsDir, String(index)), { recursive: true, force: true }); // a repeat run makes many copies
  return status;
}

async function main() {
  const repeat = repeatCount(process.env.DSH_BROWSER_REPEAT); // validated before anything starts
  const latest = process.env.DSH_VERSION ? undefined : run('npm', ['view', '@deepseek-ai/dsh', 'version'], { quiet: true }).trim();
  const versions = versionsToTest(process.env.DSH_VERSION, latest);
  const files = specFiles();
  if (!files.length) throw new Error('no spec files found in test/browser');
  if (repeat > 1) log(`each spec file runs ${repeat} times, each on a fresh copy; any failure fails the run`);
  const results = {};
  let index = 0;
  for (const version of versions) {
    const prepared = await prepare(version);
    for (const file of files) {
      const key = `dsh ${version} ${file}`;
      let failures = 0;
      for (let attempt = 1; attempt <= repeat; attempt++) {
        try {
          if (await runSpec(file, { index: index++, version, prepared, attempt }) !== 0) failures++;
        } catch (err) {
          console.error(`[browser] ${key}: ${err.message}`);
          failures++;
        }
        drop(runsDir, String(index - 1), '.dsh-test', 'npm'); // a passing copy is already gone
      }
      results[key] = { failures, repeat };
    }
    // the prepared original must still be untouched by the runs
    const pkgPath = join(prepared.home, 'profiles', PROFILE, 'package.json');
    const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, 'utf8')) : {};
    if (Object.keys(pkg.dependencies ?? {}).includes('dsh-jev-decide')) {
      throw new Error('the prepared dsh was changed by a test run');
    }
    log(`prepared dsh ${version} unchanged by the runs`);
  }
  for (const [key, r] of Object.entries(results)) log(`${r.failures ? 'FAIL' : 'ok  '} ${key}: ${r.repeat - r.failures}/${r.repeat} passed`);
  return results;
}

let results = {};
let failed = true;
try {
  results = await main();
  failed = Object.values(results).some((r) => r.failures > 0);
} catch (err) {
  console.error(`[browser] ${err.message}`);
} finally {
  for (const c of children) stopChild(c);
  await sleep(1000);
  spawnSync('git', ['worktree', 'prune'], { cwd: REPO, stdio: 'ignore' });
  if (!failed) {
    rmSync(tmp, { recursive: true, force: true });
    log('all spec files passed; temporary HOME removed');
  } else {
    drop(preparedDir);
    drop(tmp, '.npm'); // HOME is replaced, so npm's cache landed here
    log(`a spec file failed; temporary HOME kept for inspection: ${tmp}`);
  }
}
process.exitCode = failed ? 1 : 0;
