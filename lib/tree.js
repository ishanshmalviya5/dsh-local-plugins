// Comparing package folders file by file. A package's own content never includes
// its git metadata or its installed dependencies.
import { lstat, readdir, readFile, readlink } from 'node:fs/promises';
import { join } from 'node:path';

export const SKIP = ['.git', 'node_modules'];

/** Relative paths of every file and symlink under `root`. */
export async function listFiles(root, rel = '') {
  const found = [];
  for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
    if (SKIP.includes(entry.name)) continue;
    const path = join(rel, entry.name);
    if (entry.isDirectory()) found.push(...await listFiles(root, path));
    else found.push(path);
  }
  return found;
}

/** Same kind of entry with the same content; false when either one is missing. */
export async function sameEntry(a, b) {
  const [x, y] = await Promise.all([a, b].map((p) => lstat(p).catch(() => null)));
  if (!x || !y) return false;
  if (x.isSymbolicLink() || y.isSymbolicLink()) return x.isSymbolicLink() && y.isSymbolicLink() && await readlink(a) === await readlink(b);
  if (!x.isFile() || !y.isFile()) return false;
  return (await readFile(a)).equals(await readFile(b));
}

/** Both folders hold the same files with the same content. */
export async function sameTree(a, b) {
  const [x, y] = await Promise.all([listFiles(a), listFiles(b)]);
  if (x.length !== y.length) return false;
  for (const rel of x) if (!await sameEntry(join(a, rel), join(b, rel))) return false;
  return true;
}
