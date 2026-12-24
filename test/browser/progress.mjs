// The browser suite's one-line progress file. Pure function.

function span(ms) {
  const s = Math.round(ms / 1000);
  const two = (n) => String(n).padStart(2, '0');
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${two(s % 60)}s`;
  return `${Math.floor(s / 3600)}h${two(Math.floor(s / 60) % 60)}m${two(s % 60)}s`;
}

// `specMs` is the time the finished spec runs took, added up.
export function progressLine({ done, total, failed, elapsedMs, specMs, workers }) {
  const left = total - done;
  const estimate = done ? `about ${span((specMs / done) * left / Math.max(1, Math.min(workers, left)))} left` : 'time left unknown';
  return `${done}/${total} done, ${failed} failed, elapsed ${span(elapsedMs)}, ${estimate}`;
}
