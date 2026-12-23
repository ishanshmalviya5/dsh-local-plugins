// A password or token in a git address is for git only: nothing the manager shows,
// sends to an agent or writes to its operation log may carry it.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { makeWorld, makeGitOrigin, g } from './helpers.js';
import { createHandler, API } from '../lib/routes.js';
import { createOps } from '../lib/ops.js';
import { loadRegistry, saveRegistry } from '../lib/registry.js';
import { hasUrlPassword, redact } from '../lib/redact.js';

const SECRET = 'not-a-real-password-123';

// keep the developer's git config and credential store out of it: a successful
// login would otherwise be offered to the system keychain
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'credential.helper', GIT_CONFIG_VALUE_0: '',
  no_proxy: '127.0.0.1', NO_PROXY: '127.0.0.1',
});

let w, ops, logFile, server, url, origin;

/** A git origin over HTTP ("dumb" protocol) that only answers the right password. */
beforeEach(async () => {
  w = makeWorld();
  logFile = join(w.base, 'logs', 'operations.jsonl');
  ops = createOps({ logFile });
  origin = makeGitOrigin(w.base, 'private-plugin');
  g(origin.bare, 'update-server-info');
  const expected = `Basic ${Buffer.from(`fake-user:${SECRET}`).toString('base64')}`;
  server = createServer((req, res) => {
    if (req.headers.authorization !== expected) { res.writeHead(401, { 'www-authenticate': 'Basic realm="t"' }); return res.end(); }
    const file = join(w.base, normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    let data;
    try { data = readFileSync(file); } catch { res.writeHead(404); return res.end(); }
    res.writeHead(200);
    res.end(data);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://fake-user:${SECRET}@127.0.0.1:${server.address().port}/private-plugin.git`;
});
afterEach(() => { server.close(); server.closeAllConnections(); w.cleanup(); });

const handler = () => createHandler({ mgr: w.mgr, ops, env: w.env, port: () => 1, connection: { requestRejection: () => undefined }, logger: { error() {}, warn() {} } });

/** What the browser receives, as text. */
async function call(action, body = {}) {
  const req = new EventEmitter();
  req.method = 'POST'; req.url = `${API}/${action}`; req.headers = { 'content-type': 'application/json' };
  let text = '';
  const res = { writeHead() {}, end(t) { text = t; } };
  const done = handler()(req, res);
  req.emit('data', Buffer.from(JSON.stringify(body)));
  req.emit('end');
  await done;
  return { text, json: JSON.parse(text) };
}

/** Run a background action to its end. */
async function run(action, body) {
  const { json } = await call(action, body);
  assert.ok(json.ok, JSON.stringify(json));
  while (ops.busy()) await new Promise((r) => setTimeout(r, 20));
  return ops.get(json.value.opId);
}

const clean = (text, what) => assert.ok(!String(text).includes(SECRET), `${what} shows the password: ${String(text).slice(Math.max(0, String(text).indexOf(SECRET) - 120), String(text).indexOf(SECRET) + 40)}`);

test('add with a password in the address: git uses it, state, op, history and the log file never show it', async () => {
  const op = await run('add', { input: url });
  assert.equal(op.status, 'ok', op.error);
  assert.equal(loadRegistry(w.env.registryFile).plugins['private-plugin'].source.url, url, 'git keeps the working address');
  for (const [action, body] of [['state', {}], ['op', { id: op.id }], ['history', {}]]) clean((await call(action, body)).text, action);
  assert.ok(existsSync(logFile));
  clean(readFileSync(logFile, 'utf8'), 'operations.jsonl');
  const checked = await run('check', {});
  assert.equal(checked.status, 'ok', checked.error);
  assert.doesNotMatch(JSON.stringify(checked.log), /check failed/, 'the origin is still reachable with the stored address');
});

test('a failed add offers no retry with a masked address, and a busy refusal does not quote it', async () => {
  const failed = await run('add', { input: `${url}#no-such-ref` });
  assert.equal(failed.status, 'error');
  const state = await call('state');
  clean(state.text, 'state after a failed add');
  assert.equal(state.json.value.lastOp.request, null, 'Retry would send the masked address');

  const release = Promise.withResolvers();
  ops.start('add', url, () => release.promise, { action: 'add', body: { input: url } });
  const busy = await call('check', {});
  assert.equal(busy.json.error.code, 'BUSY');
  clean(busy.text, 'the busy refusal');
  clean(JSON.stringify([ops.current(), ops.get(2)]), 'the running operation');
  release.resolve();
});

test('an override range with a password can still be replayed: applyDep uses the saved override', async () => {
  const op = ops.start('apply override', 'x', () => {}, { action: 'applyDep', body: { name: 'x', dep: 'y', range: `git+${url}` } });
  await op.promise;
  assert.deepEqual(ops.get(op.id).request, { action: 'applyDep', body: { name: 'x' } });
  const saved = ops.start('dependency override', 'x', () => {}, { action: 'setDep', body: { name: 'x', dep: 'y', range: `git+${url}` } });
  await saved.promise;
  assert.equal(ops.get(saved.id).request, null, 'setDep without its range would remove the override');
});

test('always-allowed scripts and the agent prompts never carry the password', async () => {
  await run('add', { input: url });
  await run('trust', { name: 'private-plugin', trust: true });
  assert.equal(loadRegistry(w.env.registryFile).plugins['private-plugin'].trustedOrigin, url, 'trust still compares the real address');
  clean((await call('state')).text, 'state');
  for (const mode of ['work', 'squash']) clean(w.mgr.agentDraft({ name: 'private-plugin', mode }).text, `${mode} prompt`);
  const r = loadRegistry(w.env.registryFile);
  r.plugins['private-plugin'].pending = { worktree: join(w.env.workDir, 'private-plugin'), branch: 'update', target: 'abc', conflicts: ['index.js'] };
  saveRegistry(w.env.registryFile, r);
  clean(w.mgr.agentDraft({ name: 'private-plugin', mode: 'conflict' }).text, 'conflict prompt');
  r.plugins['private-plugin'].pending = null;
  r.notices = [{ id: 'n', kind: 'crash', plugin: 'private-plugin', title: 't', message: 'm' }];
  saveRegistry(w.env.registryFile, r);
  clean(w.mgr.agentDraft({ name: 'private-plugin', mode: 'crash' }).text, 'crash prompt');
});

test('an operation log written by an earlier release is cleaned on disk at start', async () => {
  mkdirSync(dirname(logFile), { recursive: true });
  const old = (id, extra) => JSON.stringify({ id, kind: 'add', plugin: url, action: 'add', status: 'error', startedAt: '2026-01-01T00:00:00.000Z', durationMs: 5, error: `cannot clone ${url}`, ...extra });
  writeFileSync(`${logFile}.1`, `${old(1)}\n`);
  writeFileSync(logFile, `${old(2)}\nnot json ${url}\n${JSON.stringify({ id: 3, kind: 'check', plugin: 'all', status: 'ok' })}\n`);
  ops = createOps({ logFile });
  for (const file of [logFile, `${logFile}.1`]) clean(readFileSync(file, 'utf8'), file);
  assert.deepEqual(ops.history().map((o) => o.id), [3, 2, 1], 'the history itself is kept');
  assert.equal(statSync(logFile).mode & 0o777, 0o600);
});

test('a registry written by an earlier release is shown clean, and keeps the address git needs', async () => {
  await run('add', { input: url });
  const r = loadRegistry(w.env.registryFile);
  const p = r.plugins['private-plugin'];
  p.lastError = `cannot reach ${url}`;
  p.update = { available: false, checkedAt: 1, error: `cannot reach ${url}`, warning: url };
  r.notices = [{ id: 'n', kind: 'info', plugin: null, title: url, message: `failed: ${url}` }];
  r.quarantine = { broken: { entry: { source: { type: 'git', url }, originalSpec: `git+${url}` }, problems: ['x'], at: 1 } };
  saveRegistry(w.env.registryFile, r);
  clean((await call('state')).text, 'state');
  assert.equal(loadRegistry(w.env.registryFile).plugins['private-plugin'].source.url, url);
});

test('every form of credential in an address is masked, and ordinary addresses are not', () => {
  for (const [input, expected] of [
    ['https://fake-user:fake@pass@host.example/r.git', 'https://***@host.example/r.git'],
    ['https://fake-user:fake/pa?ss#word@host.example/r.git', 'https://***@host.example/r.git'],
    ['git+https://fake-token@host.example/r.git#v1', 'git+https://***@host.example/r.git#v1'],
    ['https://host.example:8443/@scope/pkg', 'https://host.example:8443/@scope/pkg'],
    ['http://[::1]:80/a@b', 'http://[::1]:80/a@b'],
    ['git@host.example:owner/repo', 'git@host.example:owner/repo'],
  ]) assert.equal(redact(input), expected, input);
});

const WARNING = /will be saved in plain text on disk/;

test('only an address that carries a password or token is warned about', () => {
  for (const address of [url, `git+${url}`, 'https://not-a-real-token@example.invalid/o/r.git', `ssh://git:${SECRET}@example.invalid/o/r.git`, `${url}#v1.0.0`]) {
    assert.equal(hasUrlPassword(address), true, address);
  }
  for (const address of ['git@example.invalid:o/r.git', 'ssh://git@example.invalid/o/r.git', 'git+ssh://git@example.invalid/o/r.git#v1', 'https://example.invalid:8080/o/r@v1.git', 'github:o/r', '@scope/pkg@1.0.0', '^1.0.0', undefined]) {
    assert.equal(hasUrlPassword(address), false, String(address));
  }
});

test('add with a password in the address still adds, and warns without showing it', async () => {
  const op = await run('add', { input: url });
  assert.equal(op.status, 'ok', op.error);
  const warnings = op.log.filter((line) => WARNING.test(line));
  assert.equal(warnings.length, 1, op.log.join('\n'));
  assert.match(warnings[0], /^warning: .*SSH address.*git credential helper/);
  clean(warnings[0], 'the warning');
});

test('migrate of a plugin installed from such an address is flagged before, and warns', async () => {
  const profileFile = join(w.env.profileDir, 'package.json');
  const profile = JSON.parse(readFileSync(profileFile, 'utf8'));
  profile.dependencies['private-plugin'] = `git+${url}`;
  writeFileSync(profileFile, JSON.stringify(profile));
  const installed = join(w.env.profileDir, 'node_modules', 'private-plugin');
  g(w.base, 'clone', '-q', origin.bare, installed);
  rmSync(join(installed, '.git'), { recursive: true, force: true });

  const listed = await call('installed');
  clean(listed.text, 'installed');
  assert.deepEqual(listed.json.value.profile.filter((x) => x.secret).map((x) => x.name), ['private-plugin']);

  const op = await run('migrate', { name: 'private-plugin' });
  assert.equal(op.status, 'ok', op.error);
  assert.equal(op.log.filter((line) => WARNING.test(line)).length, 1, op.log.join('\n'));
  clean(op.log.join('\n'), 'the operation log');
});
