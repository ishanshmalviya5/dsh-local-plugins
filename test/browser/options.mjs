// Option parsing for the browser suite. Pure function, no I/O, so the runner
// and the unit tests share one definition.

export const MAX_REPEAT = 100;

// DSH_BROWSER_REPEAT=10 runs every test in each spec file 10 times. Unset means once.
export function repeatCount(raw) {
  if (raw === undefined || raw === '') return 1;
  if (!/^[1-9]\d*$/.test(raw) || Number(raw) > MAX_REPEAT) {
    throw new Error(`DSH_BROWSER_REPEAT must be a whole number from 1 to ${MAX_REPEAT}, got "${raw}"`);
  }
  return Number(raw);
}

export const OLDEST_SUPPORTED = '0.2.2-rc.5';

// Both supported releases, unless DSH_VERSION names a single one.
export function versionsToTest(requested, latest) {
  return requested ? [requested] : [...new Set([OLDEST_SUPPORTED, latest])];
}

export const MAX_WORKERS = 16;

// DSH_BROWSER_WORKERS spec files run at the same time. Unset: one for every three
// cores and every 4 GB (a worker is a dsh web and a Chromium), from 1 to 4.
export function workerCount(raw, { cpus, memoryGb }) {
  if (raw === undefined || raw === '') return Math.max(1, Math.min(4, Math.floor(cpus / 3), Math.floor(memoryGb / 4)));
  if (!/^[1-9]\d*$/.test(raw) || Number(raw) > MAX_WORKERS) {
    throw new Error(`DSH_BROWSER_WORKERS must be a whole number from 1 to ${MAX_WORKERS}, got "${raw}"`);
  }
  return Number(raw);
}
