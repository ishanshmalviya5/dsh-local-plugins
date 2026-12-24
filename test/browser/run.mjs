#!/usr/bin/env node
// Browser suite runner: one command, a prepared dsh per supported version, a
// fresh copy of it for every spec file (own DSH_HOME and ports), one Playwright
// run per file, DSH_BROWSER_WORKERS files at a time (1: one after another).
//
//   npm run test:browser              dsh 0.2.2-rc.5 and the latest published one
//   DSH_VERSION=0.3.0 npm run test:browser
//   DSH_BROWSER_REPEAT=10 npm run test:browser
//   DSH_BROWSER_WORKERS=1 npm run test:browser
//
// Ports are picked free (ports.mjs) unless DSH_BROWSER_PORT names the first. The
// path of a one-line progress file is printed at the start. With more than one
// worker, each file's output is printed in one block when it ends.
//
// A failed run keeps its logs and dsh home, not the installs (over 1 GB per copy);
// DSH_BROWSER_KEEP=1 keeps everything.
// Everything lives under a fresh temporary HOME. The real ~/.dsh and port 3080
// are refused by test/browser/guard.mjs before anything starts.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, platform, tmpdir, totalmem } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertIsolated } from './guard.mjs';
import { cloneHead } from './clone.mjs';
import { fakeModelEnv } from './fake-model.mjs';
import { repeatCount, versionsToTest, workerCount } from './options.mjs';
import { limit, runPool } from './pool.mjs';
import { claimPortBlocks, listenOn, PORT_OFFSETS } from './ports.mjs';
import { progressLine } from './progress.mjs';
import { stopGroup } from './stop.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HERE = join(REPO, 'test', 'browser');
const PROFILE = 'lpm-test';
// Extra environment for one spec file's dsh web (fault injection, see lib/txn.js).
const SERVER_ENV = { 'failed-apply.spec.mjs': { LPM_FAIL_AT: 'linked' } };
// Spec files with agent sessions: their dsh web talks to the fake model the spec
// starts itself (fake-model.mjs), on the port after the dsh one.
const FAKE_MODEL_SPECS = new Set(['agent-session.spec.mjs', 'deploy-features.spec.mjs', 'feature-requests.spec.mjs', 'reapply-click.spec.mjs', 'reapply-self.spec.mjs']);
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

const children = [];  // every dsh web this run started
const commands = new Set(); // commands of the spec runs that are still going
let stopping = false;
const log = (msg) => console.log(`[browser] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Parallel dsh starts are slow (four at once took over 60s), so only two start at a time.
const startGate = limit(2);
let startTimeoutMs = 60_000;

async function portInUse(p) {
  const release = await listenOn(p);
  await release?.();
  return !release;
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

// Like run, without blocking the other workers. `out` is a file descriptor or
// 'inherit' to send the output there; without it, stdout is returned. Resolves to
// { status, stdout, stderr }. Each command has its own process group, so that an
// interrupted run can stop it and what it started.
function start(cmd, args, { cwd = tmp, env = baseEnv, out } = {}) {
  if (stopping) return Promise.reject(new Error('interrupted'));
  const child = spawn(cmd, args, { cwd, env, detached: true, stdio: out === undefined ? ['ignore', 'pipe', 'pipe'] : ['ignore', out, out] });
  commands.add(child);
  const text = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name]?.on('data', (d) => { text[name] += d; });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => { commands.delete(child); resolve({ status: code ?? 1, ...text }); });
  });
}

async function runQuiet(cmd, args, options) {
  const r = await start(cmd, args, options);
  if (r.status !== 0) throw new Error(`${basename(cmd)} ${args.join(' ')} failed (exit ${r.status})\n${r.stderr.trim()}`);
  return r.stdout;
}

// A function of copies.mjs in a process of its own: copying and scanning an
// install is synchronous work that would hold up every other worker.
async function copies(name, ...args) {
  const code = `import * as copies from ${JSON.stringify(new URL('./copies.mjs', import.meta.url).href)};
console.log(JSON.stringify(copies[process.argv[1]](...process.argv.slice(2))));`;
  return JSON.parse(await runQuiet(process.execPath, ['--input-type=module', '-e', code, '--', name, ...args]));
}

// Start dsh web for one home on one port; resolves to the token URL (never printed).
async function startWeb(home, port, logFile, dshBin, extraEnv) {
  if (stopping) throw new Error('interrupted');
  writeFileSync(logFile, '');
  const child = spawn(dshBin, ['--profile', PROFILE, '--port', String(port), '--no-open'],
    { cwd: dirname(home), env: envFor(home, extraEnv), detached: true, stdio: ['ignore', openSync(logFile, 'a'), openSync(logFile, 'a')] });
  children.push(child);
  try {
    const line = await waitForLine(logFile, 'dsh web: http', startTimeoutMs);
    return { child, url: line.split('dsh web: ')[1].trim() };
  } catch (err) {
    await stopGroup(child); // or it would take this worker's port later
    throw err;
  }
}

async function prepare(version, port) {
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
    const c = spawn(dshBin, ['--profile', PROFILE, '--from-default-profile', 'web', '--port', String(port), '--no-open'],
      { cwd: prepRoot, env: envFor(home), detached: true, stdio: ['ignore', openSync(logFile, 'a'), openSync(logFile, 'a')] });
    children.push(c);
    await waitForLine(logFile, 'dsh web:', 60_000);
    return { child: c };
  })();
  stopChild(child);
  await waitForPortFree(port);
  rmSync(logFile, { force: true });
  return { root: prepRoot, home };
}

function specFiles() {
  const only = process.env.DSH_BROWSER_SPECS?.split(',').map((s) => s.trim()).filter(Boolean);
  return readdirSync(HERE).filter((f) => f.endsWith('.spec.mjs') && (!only || only.includes(f))).sort();
}

// One spec file on a fresh copy. `port` is the base of this worker's block;
// `out` is where the output goes: a file descriptor, or undefined for the console.
async function runSpec(file, { index, version, prepared, attempt, port, out }) {
  const say = (msg) => (out === undefined ? log(msg) : appendFileSync(out, `[browser] ${msg}\n`));
  const modelPort = port + 1;
  if (await portInUse(port)) throw new Error(`port ${port} is already in use; set DSH_BROWSER_PORT to a free base port`);
  const runRoot = join(runsDir, String(index), '.dsh-test');
  const home = join(runRoot, 'home');
  const npmDir = join(runRoot, 'npm');
  const dshBin = join(npmDir, 'node_modules', '.bin', 'dsh');
  say(`${file}: copy ${index} of the prepared dsh ${version}, port ${port}`);
  const rewritten = await copies('copyPrepared', prepared.root, runRoot);
  say(`${file}: copy rebased (${rewritten} entries rewritten, no references left to the prepared dsh)`);
  for (const offset of PORT_OFFSETS) assertIsolated({ port: port + offset, dshHome: home, realHome, tmpHome: tmp });
  const fakeModel = FAKE_MODEL_SPECS.has(file);
  if (fakeModel && await portInUse(modelPort)) throw new Error(`port ${modelPort} (fake model) is already in use; set DSH_BROWSER_PORT to a free base port`);

  const source = join(runsDir, String(index), 'src'); // deploying registers a worktree: not in this repo
  cloneHead(REPO, source);
  const logFile = join(runsDir, String(index), 'dsh-web.log');
  const { child, url } = await startGate(async () => {
    await runQuiet(join(source, 'scripts', 'self-deploy.sh'), ['lpm-test', 'HEAD', dshBin], { cwd: source, env: envFor(home) });
    return startWeb(home, port, logFile, dshBin, { ...SERVER_ENV[file], ...(fakeModel ? fakeModelEnv(modelPort) : {}) });
  });
  let status;
  try { // from here on, whatever fails must not leave this dsh holding the port
    const leftover = await copies('assertNoReferences', runRoot, prepared.root); // after deploy and start: still nothing points at the original
    if (leftover.length) throw new Error(`copy ${index} points at the prepared dsh after deploy:\n  ${leftover.join('\n  ')}`);
    say(`${file}: copy ${index} has no references to the prepared dsh`);
    ({ status } = await start(join(REPO, 'node_modules', '.bin', 'playwright'),
      ['test', '-c', join(HERE, 'playwright.config.mjs'), '--retries=0', `--output=${join('playwright-results', version, file, String(attempt))}`, // one folder per run: Playwright empties its output folder
        join('test', 'browser', file)],
      { cwd: REPO, env: envFor(home, { DSH_BROWSER_URL: url, DSH_BROWSER_HOME: home, DSH_BROWSER_DSH_BIN: dshBin, DSH_BROWSER_DSH_VERSION: version, ...(fakeModel ? { DSH_BROWSER_MODEL_PORT: String(modelPort) } : {}) }), out: out ?? 'inherit' }));
  } finally {
    await stopGroup(child); // nothing may still write into the copy when it is removed
    await waitForPortFree(port);
  }
  if (status === 0) rmSync(join(runsDir, String(index)), { recursive: true, force: true }); // a repeat run makes many copies
  return status;
}

async function main() {
  const repeat = repeatCount(process.env.DSH_BROWSER_REPEAT); // validated before anything starts
  const asked = workerCount(process.env.DSH_BROWSER_WORKERS, { cpus: availableParallelism(), memoryGb: totalmem() / 2 ** 30 });
  const latest = process.env.DSH_VERSION ? undefined : run('npm', ['view', '@deepseek-ai/dsh', 'version'], { quiet: true }).trim();
  const versions = versionsToTest(process.env.DSH_VERSION, latest);
  const files = specFiles();
  if (!files.length) throw new Error('no spec files found in test/browser');
  if (repeat > 1) log(`each spec file runs ${repeat} times, each on a fresh copy; any failure fails the run`);

  const workers = Math.min(asked, files.length * repeat);
  if (workers > 1) startTimeoutMs = 180_000;
  const { bases, release } = await claimPortBlocks(workers, { requested: process.env.DSH_BROWSER_PORT });
  ports = release;
  log(`${workers} worker${workers > 1 ? 's' : ''}, port${workers > 1 ? 's' : ''} from ${bases.join(', ')}`);

  const progressFile = `${tmp}.progress`; // beside the temporary HOME, so it outlives it
  const total = versions.length * files.length * repeat;
  let done = 0, failed = 0, specMs = 0, firstSpecAt;
  const report = () => writeFileSync(progressFile, `${progressLine({ done, total, failed, elapsedMs: firstSpecAt ? Date.now() - firstSpecAt : 0, specMs, workers })}\n`);
  report();
  log(`progress: ${progressFile}`);

  const results = {};
  let index = 0;
  for (const version of versions) {
    const prepared = await prepare(version, bases[0]);
    const jobs = [];
    for (const file of files) {
      const key = `dsh ${version} ${file}`;
      results[key] = { failures: 0, repeat };
      for (let attempt = 1; attempt <= repeat; attempt++) jobs.push({ file, key, attempt });
    }
    firstSpecAt ??= Date.now();
    await runPool(jobs, workers, async ({ file, key, attempt }, slot) => {
      if (stopping) return;
      const mine = index++;
      const outFile = join(runsDir, `${mine}.log`);
      let out;
      if (workers > 1) {
        mkdirSync(runsDir, { recursive: true });
        out = openSync(outFile, 'a');
        log(`${key}: started`);
      }
      const began = Date.now();
      let status = 1, error;
      try {
        status = await runSpec(file, { index: mine, version, prepared, attempt, port: bases[slot], out });
      } catch (err) {
        error = err.message;
      }
      const took = Date.now() - began;
      if (workers > 1) {
        closeSync(out);
        log(`---- ${key} (${attempt}/${repeat}): ${status === 0 ? 'passed' : 'FAILED'} in ${Math.round(took / 1000)}s`);
        process.stdout.write(readFileSync(outFile, 'utf8'));
        rmSync(outFile, { force: true });
      }
      if (error) console.error(`[browser] ${key}: ${error}`);
      if (status !== 0) { results[key].failures++; failed++; }
      done++;
      specMs += took;
      report();
      drop(runsDir, String(mine), '.dsh-test', 'npm'); // a passing copy is already gone
    });
    if (stopping) throw new Error('interrupted');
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

let ports = async () => {};

// Everything this run started is in its own process group, so Ctrl-C reaches only
// this process. Playwright gets SIGINT first, to stop what its specs started.
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    log(`interrupted; stopping what this run started (temporary HOME kept: ${tmp})`);
    const running = [...commands];
    for (const c of running) { try { process.kill(-c.pid, 'SIGINT'); } catch { /* already gone */ } }
    for (let t = 0; t < 100 && running.some((c) => commands.has(c)); t++) await sleep(100);
    await Promise.all([...commands, ...children].map((c) => stopGroup(c)));
    process.exit(code);
  });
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
  await ports();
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
