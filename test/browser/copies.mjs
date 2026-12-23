// Copying a prepared dsh for one test file. A copy keeps the same layout, but
// every absolute symlink and every text reference to the prepared folder is
// rewritten to the copy, and the result is checked: nothing may still point at
// the prepared original.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const MAX_TEXT = 5 * 1024 * 1024;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    let st;
    try { st = lstatSync(p); } catch (err) { if (err.code === 'ENOENT') continue; throw err; } // a running dsh's git locks come and go
    out.push({ p, st });
    if (st.isDirectory()) walk(p, out);
  }
  return out;
}

const inside = (p, root) => p === root || p.startsWith(root + sep);

function textOf(p, st) {
  if (!st.isFile() || st.size > MAX_TEXT) return null;
  let buf;
  try { buf = readFileSync(p); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  if (buf.includes(0)) return null; // binary
  return buf.toString('utf8');
}

// Copy `prepared` to `dest` and rebase it. Returns the number of entries rewritten.
export function copyPrepared(prepared, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(prepared, dest, { recursive: true, verbatimSymlinks: true });
  let rewritten = 0;
  for (const { p, st } of walk(dest)) {
    if (st.isSymbolicLink()) {
      const target = readlinkSync(p);
      const resolved = resolve(dirname(p), target);
      if (!inside(resolved, prepared)) continue;
      const next = join(dest, relative(prepared, resolved));
      unlinkSync(p);
      symlinkSync(next, p);
      rewritten++;
      continue;
    }
    const text = textOf(p, st);
    if (text !== null && text.includes(prepared)) {
      writeFileSync(p, text.split(prepared).join(dest));
      rewritten++;
    }
  }
  const leftover = assertNoReferences(dest, prepared);
  if (leftover.length) throw new Error(`copy still points at the prepared dsh:\n  ${leftover.join('\n  ')}`);
  return rewritten;
}

// Every symlink and text file under `root` that still refers to `prepared`.
export function assertNoReferences(root, prepared) {
  const leftover = [];
  for (const { p, st } of walk(root)) {
    if (st.isSymbolicLink()) {
      const target = readlinkSync(p);
      const resolved = isAbsolute(target) ? target : resolve(dirname(p), target);
      if (inside(resolved, prepared)) leftover.push(`symlink ${p} -> ${target}`);
      continue;
    }
    const text = textOf(p, st);
    if (text !== null && text.includes(prepared)) leftover.push(`text ${p}`);
  }
  return leftover;
}

export function removeTree(p) {
  if (existsSync(p)) rmSync(p, { recursive: true, force: true });
}
