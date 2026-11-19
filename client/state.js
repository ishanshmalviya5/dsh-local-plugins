import { useEffect, useState } from 'react';
import { call } from './api.js';
export { call, waitForOperation } from './api.js';

/** One shared poller for the section and the sidebar badge. */
export function createStateStore() {
  let snapshot = null;
  let error = null;
  const listeners = new Set();
  let timer = null;
  let inflight = false;
  const emit = () => { for (const l of listeners) l(); };
  // `refresh()` is a user-driven read (mount, after an action): the server recomputes git state.
  // The timer's `poll` reads may be answered from the server's short-lived git cache.
  async function refresh({ poll = false } = {}) {
    if (inflight) return;
    inflight = true;
    try { snapshot = await call('state', poll ? {} : { fresh: true }); error = null; } catch (err) { error = err.message; }
    inflight = false;
    emit();
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (!listeners.size) return;
    timer = setTimeout(tick, snapshot?.op ? 1000 : 15000);
  }
  // A background tab has nobody to show the badge to: skip the idle poll (an operation in flight still
  // polls) and catch up the moment the tab is visible again.
  function tick() {
    if (document.hidden && !snapshot?.op) { schedule(); return; }
    refresh({ poll: true });
  }
  const onVisible = () => { if (!document.hidden && listeners.size) refresh(); };
  return {
    get: () => ({ snapshot, error }),
    refresh,
    subscribe(l) {
      listeners.add(l);
      if (listeners.size === 1) { document.addEventListener('visibilitychange', onVisible); refresh(); }
      return () => { listeners.delete(l); if (!listeners.size) { clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); } };
    },
  };
}

export function useStore(store) {
  const [, force] = useState(0);
  useEffect(() => store.subscribe(() => force((n) => n + 1)), [store]);
  return store.get();
}
