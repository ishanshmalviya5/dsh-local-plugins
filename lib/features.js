import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { redact } from './redact.js';

const VERSION = 1;
const ID_RE = /^[a-f0-9]{64}$/;
const SHA_RE = /^[a-f0-9]{40,64}$/;
const SENSITIVE_KEY = /(?:token|secret|password|passwd|api.?key|authorization|credential|cookie)/i;
const ARTIFACT_NAMES = {
  base: 'base.txt',
  commit: 'commit.txt',
  patch: 'patch.diff',
  session: 'session.json',
  summary: 'summary.md',
  touched: 'touched.json',
};

function secureDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir).isDirectory()) throw new Error(`${dir} is not a real directory`);
  try { chmodSync(dir, 0o700); } catch { /* best effort on unusual filesystems */ }
}

function secureFile(file) {
  try { chmodSync(file, 0o600); } catch { /* best effort on unusual filesystems */ }
}

function fsyncFile(file) {
  const fd = openSync(file, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function fsyncDir(dir) {
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function writeAtomic(file, value) {
  secureDir(dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let ready = false;
  try {
    writeFileSync(tmp, value, { mode: 0o600 });
    fsyncFile(tmp);
    renameSync(tmp, file);
    ready = true;
    secureFile(file);
    fsyncDir(dirname(file));
  } finally {
    if (!ready) rmSync(tmp, { recursive: true, force: true });
  }
}

function workFile(repo) {
  return join(repo, '.git', 'lpm', 'work-sessions.json');
}

function featureRoot(repo) {
  return join(repo, '.git', 'lpm', 'features');
}

function parseBindings(file) {
  if (!existsSync(file)) return { version: VERSION, bindings: {} };
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  if (!parsed || parsed.version !== VERSION || !parsed.bindings || typeof parsed.bindings !== 'object' || Array.isArray(parsed.bindings)) {
    throw new Error('the Work-on-it session binding file is invalid; remove .git/lpm/work-sessions.json and try again');
  }
  return parsed;
}

function bindingPaths(repo, plugin) {
  const bindings = parseBindings(workFile(repo));
  const current = bindings.bindings[plugin];
  if (!current) return [];
  const list = Array.isArray(current) ? current : [current];
  for (const binding of list) {
    const ids = Array.isArray(binding?.sessionIds) ? binding.sessionIds : binding?.sessionId ? [binding.sessionId] : [];
    if (!binding || typeof binding !== 'object' || !ids.length || ids.some((id) => typeof id !== 'string' || !id) || !SHA_RE.test(binding.base) || typeof binding.recordedAt !== 'string') {
      throw new Error('the Work-on-it session binding is invalid; record Work on it again');
    }
    binding.sessionIds = [...new Set(ids)];
    binding.sessionId = binding.sessionIds[0];
  }
  return list.sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
}

export async function recordWorkSession(repo, plugin, sessionId, base) {
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 1000 || /[\u0000-\u001f\u007f]/.test(sessionId)) {
    throw Object.assign(new Error('sessionId must be a non-empty session identifier'), { status: 400 });
  }
  if (!SHA_RE.test(base)) throw new Error('the local branch does not currently name a valid commit');
  const file = workFile(repo);
  const bindings = parseBindings(file);
  const binding = { sessionId, base, recordedAt: new Date().toISOString() };
  const previous = bindings.bindings[plugin];
  const list = previous == null ? [] : Array.isArray(previous) ? previous : [previous];
  const sameBase = list.find((entry) => entry.base === base);
  if (sameBase) {
    const ids = Array.isArray(sameBase.sessionIds) ? sameBase.sessionIds : [sameBase.sessionId];
    if (!ids.includes(sessionId)) ids.push(sessionId);
    sameBase.sessionIds = ids;
    sameBase.sessionId = ids[0];
  } else {
    binding.sessionIds = [sessionId];
    list.push(binding);
  }
  bindings.bindings[plugin] = list;
  writeAtomic(file, `${JSON.stringify(bindings, null, 2)}\n`);
  return { name: plugin, sessionId, base };
}

export function pendingWorkSession(repo, plugin) {
  const bindings = bindingPaths(repo, plugin);
  return bindings[0] ?? null;
}

export function discardWorkSession(repo, plugin) {
  const file = workFile(repo);
  const bindings = parseBindings(file);
  if (!bindings.bindings[plugin]) return { discarded: false };
  delete bindings.bindings[plugin];
  writeAtomic(file, `${JSON.stringify(bindings, null, 2)}\n`);
  return { discarded: true };
}

function consumeBinding(repo, plugin, expected) {
  const file = workFile(repo);
  const bindings = parseBindings(file);
  const current = bindings.bindings[plugin];
  const list = current == null ? [] : Array.isArray(current) ? current : [current];
  const index = list.findIndex((binding) => binding.sessionId === expected.sessionId && binding.base === expected.base && binding.recordedAt === expected.recordedAt);
  if (index < 0) return false;
  list.splice(index, 1);
  if (list.length) bindings.bindings[plugin] = list;
  else delete bindings.bindings[plugin];
  writeAtomic(file, `${JSON.stringify(bindings, null, 2)}\n`);
  return true;
}

function stableId(binding, plugin, commit) {
  const sessionIds = Array.isArray(binding.sessionIds) ? binding.sessionIds : [binding.sessionId];
  return createHash('sha256').update(JSON.stringify([VERSION, plugin, sessionIds, binding.base, commit])).digest('hex');
}

function cleanStaging(root) {
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.name.startsWith('.tmp-feature-') || entry.name.startsWith('.invalid-feature-')) {
        rmSync(join(root, entry.name), { recursive: true, force: true });
      }
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

function runGitToFile(repo, args, file) {
  return new Promise((resolvePromise, reject) => {
    const fd = openSync(file, 'wx', 0o600);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      closeSync(fd);
    };
    const child = spawn('git', ['-C', repo, ...args], {
      stdio: ['ignore', fd, 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-64 * 1024);
    });
    child.once('error', (err) => {
      close();
      reject(new Error(redact(err.message)));
    });
    child.once('close', (code, signal) => {
      close();
      secureFile(file);
      if (code === 0) resolvePromise();
      else reject(new Error(redact(stderr.trim() || `git exited ${code ?? signal}`)));
    });
  });
}

function redactText(value, repo) {
  let text = redact(value);
  const home = homedir();
  if (home) text = text.split(home).join('~');
  if (repo) text = text.split(repo).join('<plugin-repo>');
  return text.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '***@***');
}

function redactSnapshot(value, repo) {
  const json = JSON.stringify(value, (key, item) => {
    if (typeof item === 'string' && SENSITIVE_KEY.test(key)) return '***';
    if (typeof item !== 'string') return item;
    return redactText(item, repo);
  });
  if (json === undefined) return {};
  return JSON.parse(json);
}

// dsh records a session's workspace with links resolved; the repo path may still go through one.
function realPath(path) {
  try { return realpathSync(String(path)); } catch { return resolve(String(path)); }
}

async function readSnapshot(readSession, sessionId, repo, log) {
  if (typeof readSession !== 'function') {
    const message = 'feature session capture is unavailable';
    log?.(`warning: ${sessionId}: ${message}; deployment continues`);
    return { id: sessionId, status: 'unavailable', error: message };
  }
  try {
    const raw = await readSession(sessionId);
    const identity = raw?.session?.id ?? raw?.id;
    const cwd = raw?.session?.cwd ?? raw?.header?.cwd ?? raw?.cwd;
    if (identity !== sessionId) {
      throw new Error('the bound session identity did not match');
    }
    if (!cwd || realPath(cwd) !== realPath(repo)) {
      throw new Error('the bound session belongs to a different workspace');
    }
    const snapshot = redactSnapshot(raw, repo);
    return snapshot && typeof snapshot === 'object' ? snapshot : { id: sessionId, snapshot };
  } catch (err) {
    const reason = redact(err?.message ?? String(err));
    log?.(`warning: could not read session ${sessionId}: ${reason}; deployment continues`);
    return { id: sessionId, status: 'unavailable', error: reason };
  }
}

function runGit(repo, args, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn('git', ['-C', repo, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const stdout = [];
    let stderr = '';
    let size = 0;
    child.stdout.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        child.kill('SIGTERM');
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + String(chunk)).slice(-64 * 1024);
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (size > maxBytes) reject(new Error('git output is too large to summarize safely'));
      else if (code === 0) resolvePromise(Buffer.concat(stdout).toString('utf8'));
      else reject(new Error(redact(stderr.trim() || `git exited ${code ?? signal}`)));
    });
  });
}

function collectMessageText(value, wantedRole, found = [], role = 'none') {
  if (value === null || value === undefined) return found;
  if (typeof value === 'string') {
    if (role === wantedRole) found.push(value);
    return found;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectMessageText(item, wantedRole, found, role);
    return found;
  }
  if (typeof value !== 'object' || value.type === 'reasoning') return found;
  const nextRole = typeof value.role === 'string'
    ? value.role
    : value.type === 'user/message'
      ? 'user'
      : value.type === 'assistant/message'
        ? 'assistant'
        : role;
  // dsh sends its own context as user messages too; `source` tells mine apart
  if (nextRole === 'user' && value.source?.kind && value.source.kind !== 'user') return found;
  if (Array.isArray(value.events)) collectMessageText(value.events, wantedRole, found, nextRole);
  if (Array.isArray(value.sessions)) collectMessageText(value.sessions, wantedRole, found, nextRole);
  if (Array.isArray(value.messages)) collectMessageText(value.messages, wantedRole, found, nextRole);
  if (typeof value.message === 'object') collectMessageText(value.message, wantedRole, found, nextRole); // dsh replies: data.message
  if (value.data !== undefined) collectMessageText(value.data, wantedRole, found, nextRole);
  if (value.content !== undefined) collectMessageText(value.content, wantedRole, found, nextRole);
  if (value.text !== undefined) collectMessageText(value.text, wantedRole, found, nextRole);
  return found;
}

function buildFeatureSummary(session, commits, touchedFiles) {
  const user = collectMessageText(session, 'user', []).filter((line, index, all) => line.trim() && all.indexOf(line) === index);
  const commitLines = commits.split('\n').map((line) => redactText(line.trim())).filter(Boolean);
  const commitTitle = commitLines[0] || '';
  const name = /^local edits\b/i.test(commitTitle) ? (user.at(-1) || 'Custom plugin feature') : (commitTitle || 'Custom plugin feature');
  const description = user.at(-1) || commitLines.slice(1).join(' ') || `Changes ${touchedFiles.length} file(s).`;
  const assistant = collectMessageText(session, 'assistant', []).filter((line, index, all) => line.trim() && all.indexOf(line) === index);
  const behaviorChanges = [...new Set([
    ...assistant.slice(-6),
    touchedFiles.length ? `Touches: ${touchedFiles.join(', ')}` : '',
  ].filter(Boolean))];
  const summary = [
    `# ${name}`,
    '',
    '## Description',
    description,
    '',
    '## User requests',
    ...(user.length ? user.map((line) => `- ${line}`) : ['- (not available in captured session)']),
    '',
    '## Git changes',
    ...(commitLines.length ? commitLines.map((line) => `- ${line}`) : ['- (no commit message available)']),
    '',
    '## Touched files',
    ...(touchedFiles.length ? touchedFiles.map((file) => `- ${file}`) : ['- (none)']),
    '',
    '## Captured agent context',
    ...(assistant.length ? assistant.map((line) => `- ${line}`) : ['- See session.json for the complete captured event log.']),
    '',
  ].join('\n');
  return { name, description, behaviorChanges, summary };
}

async function stageOneFeatureCapture({ repo, plugin, binding, commit, readSession, log }) {
  if (binding.base === commit) return { skip: true, binding };
  const root = featureRoot(repo);
  secureDir(dirname(root));
  secureDir(root);
  const id = stableId(binding, plugin, commit);
  const finalPath = join(root, id);
  const tempPath = join(root, `.tmp-feature-${id}-${process.pid}-${Date.now()}`);
  secureDir(tempPath);
  try {
    const artifacts = {};
    for (const [kind, filename] of Object.entries(ARTIFACT_NAMES)) artifacts[kind] = join(tempPath, filename);
    writeFileSync(artifacts.base, `${binding.base}\n`, { mode: 0o600 });
    writeFileSync(artifacts.commit, `${commit}\n`, { mode: 0o600 });
    await runGitToFile(repo, ['diff', '--binary', '--full-index', binding.base, commit], artifacts.patch);

    const namesFile = join(tempPath, '.names');
    await runGitToFile(repo, ['diff', '--name-only', '-z', binding.base, commit], namesFile);
    const touchedFiles = readFileSync(namesFile).toString('utf8').split('\0').filter(Boolean).sort();
    rmSync(namesFile);
    writeFileSync(artifacts.touched, `${JSON.stringify(touchedFiles, null, 2)}\n`, { mode: 0o600 });
    const sessionIds = Array.isArray(binding.sessionIds) ? binding.sessionIds : [binding.sessionId];
    const sessions = [];
    for (const sessionId of sessionIds) sessions.push(await readSnapshot(readSession, sessionId, repo, log));
    const session = sessions.length === 1 ? sessions[0] : { sessions };
    writeFileSync(artifacts.session, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
    const commits = await runGit(repo, ['log', '--reverse', '--format=%s%n%b', `${binding.base}..${commit}`]);
    const featureSummary = buildFeatureSummary(session, commits, touchedFiles);
    writeFileSync(artifacts.summary, featureSummary.summary, { mode: 0o600 });

    const createdAt = new Date().toISOString();
    const manifest = {
      version: VERSION,
      id,
      plugin,
      sessionId: binding.sessionId,
      sessionIds,
      createdAt,
      base: binding.base,
      commit,
      touchedFiles,
      name: featureSummary.name,
      description: featureSummary.description,
      behaviorChanges: featureSummary.behaviorChanges,
      artifacts: Object.fromEntries(Object.entries(ARTIFACT_NAMES)),
    };
    for (const file of Object.values(artifacts)) {
      secureFile(file);
      fsyncFile(file);
    }
    const manifestFile = join(tempPath, 'manifest.json');
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    fsyncFile(manifestFile);
    fsyncDir(tempPath);
    return { binding, id, finalPath, tempPath };
  } catch (err) {
    rmSync(tempPath, { recursive: true, force: true });
    throw err;
  }
}

export async function stageFeatureCapture({ repo, plugin, commit, readSession, log }) {
  const bindings = bindingPaths(repo, plugin);
  if (!bindings.length) return [];
  const root = featureRoot(repo);
  secureDir(dirname(root));
  secureDir(root);
  cleanStaging(root);
  const captures = [];
  for (let index = 0; index < bindings.length; index++) {
    const binding = bindings[index];
    const next = bindings[index + 1];
    const endCommit = next && next.base !== binding.base ? next.base : commit;
    captures.push(await stageOneFeatureCapture({ repo, plugin, binding, commit: endCommit, readSession, log }));
  }
  return captures;
}

function regularFile(file) {
  try { return lstatSync(file).isFile(); } catch { return false; }
}

function loadFeatureAt(path, plugin) {
  const id = path.slice(path.lastIndexOf(sep) + 1);
  if (!ID_RE.test(id)) return null;
  try {
    if (!lstatSync(path).isDirectory()) return null;
  } catch { return null; }
  const manifestFile = join(path, 'manifest.json');
  if (!regularFile(manifestFile)) return null;
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestFile, 'utf8')); } catch { return null; }
  if (!manifest || manifest.version !== VERSION || manifest.id !== id || manifest.plugin !== plugin) return null;
  const sessionIds = Array.isArray(manifest.sessionIds) ? manifest.sessionIds : manifest.sessionId ? [manifest.sessionId] : [];
  if (!sessionIds.length || sessionIds.some((sessionId) => typeof sessionId !== 'string' || !sessionId) || typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt))) return null;
  if (!SHA_RE.test(manifest.base) || !SHA_RE.test(manifest.commit) || stableId({ sessionId: sessionIds[0], sessionIds, base: manifest.base }, plugin, manifest.commit) !== id) return null;
  if (!Array.isArray(manifest.touchedFiles) || manifest.touchedFiles.some((x) => typeof x !== 'string')) return null;
  if (typeof manifest.name !== 'string' || !manifest.name || typeof manifest.description !== 'string' || !Array.isArray(manifest.behaviorChanges) || manifest.behaviorChanges.some((x) => typeof x !== 'string')) return null;
  if (JSON.stringify([...manifest.touchedFiles].sort()) !== JSON.stringify(manifest.touchedFiles)) return null;
  if (!manifest.artifacts || typeof manifest.artifacts !== 'object' || JSON.stringify(Object.keys(manifest.artifacts).sort()) !== JSON.stringify(Object.keys(ARTIFACT_NAMES).sort())) return null;
  const artifacts = { manifest: manifestFile };
  for (const kind of Object.keys(ARTIFACT_NAMES)) {
    if (manifest.artifacts[kind] !== ARTIFACT_NAMES[kind]) return null;
    const file = resolve(path, manifest.artifacts[kind]);
    const within = file.startsWith(resolve(path) + sep);
    if (!within || !regularFile(file)) return null;
    artifacts[kind] = file;
  }
  try {
    if (JSON.stringify(JSON.parse(readFileSync(artifacts.touched, 'utf8'))) !== JSON.stringify(manifest.touchedFiles)) return null;
    if (readFileSync(artifacts.base, 'utf8').trim() !== manifest.base || readFileSync(artifacts.commit, 'utf8').trim() !== manifest.commit) return null;
    JSON.parse(readFileSync(artifacts.session, 'utf8'));
  } catch { return null; }
  return {
    id,
    plugin,
    sessionId: sessionIds[0],
    sessionIds: [...sessionIds],
    createdAt: manifest.createdAt,
    base: manifest.base,
    commit: manifest.commit,
    touchedFiles: [...manifest.touchedFiles],
    name: manifest.name,
    description: manifest.description,
    behaviorChanges: [...manifest.behaviorChanges],
    path,
    manifestPath: manifestFile,
    artifacts,
  };
}

export function publishFeatureCapture(repo, plugin, prepared) {
  if (!prepared) return null;
  if (prepared.skip) {
    consumeBinding(repo, plugin, prepared.binding);
    return null;
  }
  const root = featureRoot(repo);
  secureDir(root);
  const valid = loadFeatureAt(prepared.finalPath, plugin);
  if (valid) {
    rmSync(prepared.tempPath, { recursive: true, force: true });
    consumeBinding(repo, plugin, prepared.binding);
    return valid;
  }
  if (existsSync(prepared.finalPath)) {
    const invalid = join(root, `.invalid-feature-${prepared.id}-${Date.now()}`);
    renameSync(prepared.finalPath, invalid);
    try { rmSync(invalid, { recursive: true, force: true }); } catch { /* cleaned on the next pass */ }
  }
  renameSync(prepared.tempPath, prepared.finalPath);
  secureDir(prepared.finalPath);
  for (const entry of readdirSync(prepared.finalPath)) secureFile(join(prepared.finalPath, entry));
  fsyncDir(root);
  const feature = loadFeatureAt(prepared.finalPath, plugin);
  if (!feature) throw new Error('the completed feature artifact failed validation');
  consumeBinding(repo, plugin, prepared.binding);
  return feature;
}

export function discardFeatureCapture(prepared) {
  if (prepared?.tempPath) rmSync(prepared.tempPath, { recursive: true, force: true });
}

export function listFeatures(repo, plugin) {
  const root = featureRoot(repo);
  secureDir(root);
  const features = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const feature = loadFeatureAt(join(root, entry.name), plugin);
    if (feature) features.push(feature);
  }
  return features.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
}

export function loadSelectedFeatures(repo, plugin, featureIds) {
  if (!Array.isArray(featureIds) || !featureIds.length || featureIds.some((id) => typeof id !== 'string' || !ID_RE.test(id))) {
    throw Object.assign(new Error('unknown feature selection'), { status: 404 });
  }
  const available = listFeatures(repo, plugin);
  const byId = new Map(available.map((feature) => [feature.id, feature]));
  const byCommit = new Map(available.map((feature) => [feature.commit, feature]));
  const selected = [];
  const seen = new Set();
  const visit = (id) => {
    if (seen.has(id)) return;
    const feature = byId.get(id);
    if (!feature) throw Object.assign(new Error(`unknown feature ${id}`), { status: 404 });
    const dependency = byCommit.get(feature.base);
    if (dependency) visit(dependency.id);
    seen.add(id);
    selected.push(feature);
  };
  for (const id of featureIds) {
    visit(id);
  }
  return selected;
}
