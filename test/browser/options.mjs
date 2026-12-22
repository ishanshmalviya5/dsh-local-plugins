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
