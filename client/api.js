const API = '/local-plugins-api';

/** POST an action. Every call has a timeout so restart races cannot hang the client. */
export async function call(action, body = {}, { timeoutMs = 15000 } = {}) {
  const res = await fetch(`${API}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    signal: AbortSignal.timeout(timeoutMs),
  });
  let data;
  try { data = await res.json(); } catch { throw new Error(`${action}: HTTP ${res.status}`); }
  if (!data.ok) {
    const e = data.error ?? {};
    throw Object.assign(new Error(typeof e === 'string' ? e : e.message ?? `${action} failed`), { code: e.code, details: e.details });
  }
  return data.value;
}

export async function waitForOperation(id, { timeoutMs = 120000, pollMs = 500 } = {}) {
  const started = Date.now();
  while (true) {
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining <= 0) {
      const err = new Error(`Operation ${id} did not finish within ${Math.ceil(timeoutMs / 1000)} seconds. It may still be running; wait for it to finish before trying again.`);
      err.code = 'OP_TIMEOUT';
      throw err;
    }
    const op = await call('op', { id }, { timeoutMs: Math.max(1, Math.min(15000, remaining)) });
    if (op?.status === 'ok') return op;
    if (op?.status === 'error') {
      const err = new Error(op.error || `Operation ${id} failed`);
      err.code = op.errorCode;
      err.details = { operation: op };
      throw err;
    }
    const delay = Math.min(Math.max(0, pollMs), Math.max(0, timeoutMs - (Date.now() - started)));
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }
}
