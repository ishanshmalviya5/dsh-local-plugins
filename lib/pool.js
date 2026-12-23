// Run `fn` over `items` with at most `limit` in flight; results keep the input order.
// Each item's failure is the caller's business: `fn` should not throw (or the first throw rejects).
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}

// Prepare all items with bounded concurrency, then commit them serially in input order.
export async function mapStaged(items, prepareLimit, prepare, commit) {
  const prepared = await mapLimit(items, prepareLimit, prepare);
  const results = new Array(items.length);
  for (let i = 0; i < prepared.length; i++) {
    results[i] = await commit(prepared[i], i);
  }
  return results;
}
