#!/usr/bin/env node
// Browser suite runner: one command, one isolated latest dsh, one Playwright run.
//
//   npm run test:browser              latest published @deepseek-ai/dsh
//   DSH_VERSION=0.3.0 npm run test:browser
//
// Everything lives under a fresh temporary HOME: a separate dsh install, a
// profile, and this repo's HEAD deployed as the manager. The real ~/.dsh and
// port 3080 are refused by test/browser/guard.mjs before anything starts.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform, tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { assertIsolated } from './guard.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HERE = join(REPO, 'test', 'browser');
const PORT = Number(process.env.DSH_BROWSER_PORT ?? 3092);
const realHome = homedir(); // read once, before HOME is replaced; only used for the guard and the browser cache

const tmp = mkdtempSync(join(tmpdir(), 'dsh-browser-'));
const dshTest = join(tmp, '.dsh-test');
const dshHome = join(dshTest, 'home');
const npmDir = join(dshTest, 'npm');
const webLog = join(tmp, 'dsh-web.log');
assertIsolated({ port: PORT, dshHome, realHome, tmpHome: tmp });

const env = { ...process.env, HOME: tmp, DSH_HOME: dshHome };
delete env.LPM_NPM_FIXTURES;
if (existsSync(join(realHome, '.npmrc'))) env.NPM_CONFIG_USERCONFIG = join(realHome, '.npmrc'); // registry settings only
const defaultBrowsers = platform() === 'darwin'
  ? join(realHome, 'Library', 'Caches', 'ms-playwright')
  : join(realHome, '.cache', 'ms-playwright');
env.PLAYWRIGHT_BROWSERS_PATH = process.env.PLAYWRIGHT_BROWSERS_PATH ?? defaultBrowsers;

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
  throw new Error(`timed out waiting for "${needle}" in the dsh log`);
}

function stopChild(child) {
  if (child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
  }
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { env, cwd: opts.cwd ?? tmp, stdio: opts.quiet ? 'pipe' : 'inherit', encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (exit ${r.status})`);
  return r.stdout;
}

async function main() {
  if (await portInUse(PORT)) throw new Error(`port ${PORT} is already in use; set DSH_BROWSER_PORT to a free port`);
  mkdirSync(npmDir, { recursive: true });
  mkdirSync(dshHome, { recursive: true });

  const version = process.env.DSH_VERSION ?? run('npm', ['view', '@deepseek-ai/dsh', 'version'], { quiet: true }).trim();
  log(`installing dsh ${version} into the temporary HOME`);
  writeFileSync(join(npmDir, 'package.json'), `${JSON.stringify({ name: 'dsh-browser-runtime', private: true, dependencies: { '@deepseek-ai/dsh': version } })}\n`);
  run('npm', ['install', '--no-fund', '--no-audit', '--loglevel=error'], { cwd: npmDir });
  run('npm', ['approve-scripts', '@deepseek-ai/dsh-subprocess-local', 'koffi', 'node-pty', '@google/genai', 'protobufjs'], { cwd: npmDir, quiet: true });
  run('npm', ['rebuild', '--loglevel=error'], { cwd: npmDir, quiet: true });
  const dshBin = join(npmDir, 'node_modules', '.bin', 'dsh');

  log('creating profile lpm-test');
  const first = spawn(dshBin, ['--profile', 'lpm-test', '--from-default-profile', 'web', '--port', String(PORT), '--no-open'],
    { cwd: dshTest, env, detached: true, stdio: ['ignore', openSync(webLog, 'a'), openSync(webLog, 'a')] });
  children.push(first);
  await waitForLine(webLog, 'dsh web:', 60_000);
  stopChild(first);
  await sleep(1000);

  log('deploying this commit as the manager');
  run(join(REPO, 'scripts', 'self-deploy.sh'), ['lpm-test', 'HEAD', dshBin], { quiet: true });

  log(`starting dsh web on port ${PORT}`);
  writeFileSync(webLog, ''); // drop the profile-creation log so the URL comes from this start
  const web = spawn(dshBin, ['--profile', 'lpm-test', '--port', String(PORT), '--no-open'],
    { cwd: dshTest, env, detached: true, stdio: ['ignore', openSync(webLog, 'a'), openSync(webLog, 'a')] });
  children.push(web);
  const urlLine = await waitForLine(webLog, 'dsh web: http', 60_000);
  const url = urlLine.split('dsh web: ')[1].trim();

  log('running Playwright (no retries)');
  const pw = spawnSync(join(REPO, 'node_modules', '.bin', 'playwright'), ['test', '-c', join(HERE, 'playwright.config.mjs'), '--retries=0'],
    { cwd: REPO, env: { ...env, DSH_BROWSER_URL: url }, stdio: 'inherit' });
  return pw.status ?? 1;
}

let status = 1;
try {
  status = await main();
} catch (err) {
  console.error(`[browser] ${err.message}`);
} finally {
  for (const c of children) stopChild(c);
  await sleep(1000);
  spawnSync('git', ['worktree', 'prune'], { cwd: REPO, stdio: 'ignore' });
  if (status === 0) {
    rmSync(tmp, { recursive: true, force: true });
    log('passed; temporary HOME removed');
  } else {
    log(`failed; temporary HOME kept for inspection: ${tmp}`);
  }
}
process.exitCode = status;
