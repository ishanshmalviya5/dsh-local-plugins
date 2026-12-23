// Single-flight operation queue: one mutating operation at a time, each with
// a streamed log the UI polls. A second request while busy is refused (409)
// rather than queued, so two git/pnpm runs never race on the same repo.
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { homedir } from 'node:os';
import { redact, scrubUrls } from './redact.js';
import { adviceFor, failureTitle } from './messages.js';

const LOG_MAX = 2 * 1024 * 1024;
const HISTORY_MAX = 20;
const OMIT = Symbol('omit');
const RESULT_KEYS = ['deployedSha', 'sha', 'snapshot', 'status', 'checked', 'noop', 'verified'];

function persistedPrimitive(value) {
  if (typeof value === 'string') return redact(value);
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return OMIT;
}

function persistedText(value) {
  if (typeof value !== 'string') return null;
  const home = homedir();
  const local = home ? redact(value).split(home).join('~') : redact(value);
  return local.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '***@***');
}

function persistedAction(op) {
  try { return persistedText(op.action ?? op.request?.action); } catch { return null; }
}

function persistedTarget(op) {
  const target = persistedText(op.target);
  if (!target || persistedAction(op) === 'add') return null;
  return target === 'all' || /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(target) ? target : null;
}

function persistedResult(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  for (const key of RESULT_KEYS) {
    try {
      const clean = persistedPrimitive(value[key]);
      if (clean !== OMIT) result[key] = clean;
    } catch { /* untrusted values may have throwing getters */ }
  }
  return Object.keys(result).length ? result : null;
}

function persistedMessages(status, action, kind, errorCode) {
  if (status !== 'error') return { title: null, advice: null };
  const failureAction = action ?? persistedText(kind);
  return {
    title: failureAction ? failureTitle(failureAction) : null,
    advice: adviceFor({ action: failureAction, code: errorCode }),
  };
}

function persistedTime(value) {
  return new Date(value).toISOString();
}

/** One JSON line per finished operation: who, what, how long, how it ended. Never contains secrets. */
function appendOpLog(file, op) {
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    try { if (statSync(file).size > LOG_MAX) renameSync(file, `${file}.1`); } catch { /* new file */ }
    const action = persistedAction(op);
    const target = persistedTarget(op);
    const errorCode = persistedPrimitive(op.errorCode);
    const { title, advice } = persistedMessages(op.status, action, op.kind, errorCode === OMIT ? null : errorCode);
    const record = {
      id: op.id,
      kind: persistedText(op.kind),
      target,
      plugin: target,
      action,
      status: op.status,
      result: persistedResult(op.result),
      commit: persistedText(op.result?.deployedSha ?? op.result?.sha),
      snapshot: persistedText(op.result?.snapshot),
      errorCode: errorCode === OMIT ? null : errorCode,
      title,
      advice,
      startedAt: persistedTime(op.startedAt),
      endedAt: persistedTime(op.endedAt),
      durationMs: op.endedAt - op.startedAt,
    };
    appendFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch { /* logging must never break an operation */ }
}

function operationTime(value, fallback = null) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function restoreOperation(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  if (!Number.isSafeInteger(record.id) || record.id < 1) return null;
  if (record.status !== 'ok' && record.status !== 'error') return null;
  let startedAt = operationTime(record.startedAt);
  const durationMs = Number.isFinite(record.durationMs) && record.durationMs >= 0 ? record.durationMs : null;
  let endedAt = operationTime(record.endedAt, startedAt !== null && durationMs !== null ? startedAt + durationMs : startedAt);
  if (startedAt === null && endedAt !== null && durationMs !== null) startedAt = endedAt - durationMs;
  if (endedAt === null && startedAt !== null && durationMs !== null) endedAt = startedAt + durationMs;
  const kind = persistedText(record.kind);
  const action = persistedText(record.action ?? record.request?.action);
  let result = persistedResult(record.result);
  if (result === null && (record.commit != null || record.snapshot != null)) {
    result = persistedResult({
      deployedSha: record.commit,
      snapshot: record.snapshot,
    });
  }
  const cleanCode = persistedPrimitive(record.errorCode);
  const errorCode = cleanCode === OMIT ? null : cleanCode;
  const { title, advice } = persistedMessages(record.status, action, kind, errorCode);
  return {
    id: record.id,
    kind,
    target: persistedText(record.target ?? record.plugin),
    status: record.status,
    log: [],
    result,
    error: null,
    needsTrust: null,
    errorCode,
    title,
    advice,
    request: null,
    startedAt,
    endedAt,
  };
}

/**
 * Releases up to 0.3.0 wrote the add address and error text into the log as they were:
 * take URL credentials out of the files already on disk. Other lines stay byte for byte.
 */
function cleanLogFile(path) {
  try {
    const contents = readFileSync(path, 'utf8');
    const cleaned = contents.split('\n').map((line) => {
      let record;
      try { record = JSON.parse(line); } catch { return line.trim() ? scrubUrls(line) : line; }
      const safe = JSON.stringify(scrubUrls(record));
      return safe === JSON.stringify(record) ? line : safe;
    }).join('\n');
    if (cleaned === contents) return;
    writeFileSync(`${path}.tmp`, cleaned, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } catch { /* no such log yet, or it cannot be rewritten: what is served is cleaned anyway */ }
}

function loadHistory(file) {
  const records = [];
  let highestId = 0;
  if (!file) return { records, highestId };
  for (const path of [`${file}.1`, file]) {
    let contents;
    cleanLogFile(path);
    try { contents = readFileSync(path, 'utf8'); } catch { continue; }
    for (const line of contents.split('\n')) {
      if (!line.trim()) continue;
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      if (Number.isSafeInteger(record?.id) && record.id > highestId) highestId = record.id;
      const operation = restoreOperation(record);
      if (operation) records.push(operation);
    }
  }
  const seen = new Set();
  const newest = [];
  for (const operation of records.reverse()) {
    if (seen.has(operation.id)) continue;
    seen.add(operation.id);
    newest.push(operation);
    if (newest.length === HISTORY_MAX) break;
  }
  return { records: newest, highestId };
}

/**
 * The request the UI may replay (Retry, the script permission prompt). It must never replay
 * a masked address. Apply override has already saved its range, so it replays without one;
 * anything else is not offered again.
 */
function replayable(request) {
  if (!request || JSON.stringify(scrubUrls(request)) === JSON.stringify(request)) return request;
  if (request.action !== 'applyDep') return null;
  const { dep, range, ...body } = request.body;
  return { action: request.action, body };
}

export function createOps({ logFile = null } = {}) {
  let current = null;
  const loaded = loadHistory(logFile);
  const history = loaded.records;
  let seq = loaded.highestId;

  function view(op) {
    if (!op) return null;
    const { promise, request, ...rest } = op;
    return { ...scrubUrls(rest), request: replayable(request), durationMs: (op.endedAt ?? Date.now()) - op.startedAt, log: op.log.slice(-400) };
  }

  return {
    current: () => view(current),
    last: () => view(history[0] ?? null),
    /** Newest first, without the (large) logs. */
    history: () => history.map((o) => { const { log, ...rest } = view(o); return { ...rest, lines: o.log.length }; }),
    get: (id) => view(current?.id === id ? current : history.find((o) => o.id === id)),
    busy: () => current !== null,

    /** Start `fn(log)` in the background; returns the op (await op.promise to join). */
    start(kind, target, fn, request = null) {
      if (current) {
        const target = scrubUrls(current.target);
        const err = new Error(`busy: ${current.kind}${target ? ` ${target}` : ''} is still running. Wait for it to finish; nothing was started.`);
        err.status = 409;
        err.code = 'BUSY';
        err.details = { running: { id: current.id, kind: current.kind, target } };
        throw err;
      }
      const op = { id: ++seq, kind, target, status: 'running', log: [], startedAt: Date.now(), endedAt: null, result: null, error: null, needsTrust: null, errorCode: null, title: null, advice: null, request };
      const log = (line) => {
        op.log.push(redact(String(line)));
        if (op.log.length > 4000) op.log.splice(0, 1000);
      };
      current = op;
      op.promise = Promise.resolve()
        .then(() => fn(log))
        .then((result) => { op.status = 'ok'; op.result = result ?? null; },
          (err) => { op.status = 'error'; op.error = redact(err?.message ?? String(err)); op.needsTrust = err?.needsTrust ?? null; op.errorCode = err?.code ?? null; const action = op.request?.action ?? op.kind; op.title = failureTitle(action); op.advice = adviceFor({ action, code: op.errorCode }); log(`ERROR: ${op.error}`); })
        .finally(() => {
          op.endedAt = Date.now();
          current = null;
          if (logFile) appendOpLog(logFile, op);
          history.unshift(op);
          if (history.length > HISTORY_MAX) history.length = HISTORY_MAX;
        });
      return op;
    },
  };
}
