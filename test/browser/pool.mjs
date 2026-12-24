// Running the browser suite's spec files side by side. No I/O.

// Run `work(job, slot)` for every job, `size` at a time; `slot` is 0..size-1 and
// belongs to one job at a time.
export async function runPool(jobs, size, work) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async (_, slot) => {
    while (next < jobs.length) await work(jobs[next++], slot);
  }));
}

// A gate that lets `max` async calls through at a time.
export function limit(max) {
  let open = max;
  const waiting = [];
  return async (call) => {
    if (open > 0) open--; else await new Promise((resolve) => waiting.push(resolve));
    try {
      return await call();
    } finally {
      const next = waiting.shift();
      if (next) next(); else open++;
    }
  };
}
