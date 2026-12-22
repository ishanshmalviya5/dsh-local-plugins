// Stop a detached child and everything in its process group, and wait until they
// have exited: a freed port alone does not mean nothing is still writing files.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function signal(pid, name) {
  try { process.kill(-pid, name); return true; } catch { return false; } // false: the group is gone
}

export async function stopGroup(child, { graceMs = 10_000 } = {}) {
  if (!signal(child.pid, 'SIGTERM')) return;
  for (let t = 0; t < graceMs; t += 100) {
    await sleep(100);
    if (!signal(child.pid, 0)) return;
  }
  signal(child.pid, 'SIGKILL');
  while (signal(child.pid, 0)) await sleep(100);
}
