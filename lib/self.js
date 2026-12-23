// Local Plugins manages itself: it is always one of the local plugins (GLOSSARY.md),
// listed with no changes of yours, and it cannot be unlinked, only deleted.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFromDir, commitRelease } from './repo.js';
import { git, revParse, uncommittedFiles } from './git.js';
import { profileSpec } from './link.js';
import { compareVersions } from './sources.js';
import { readJson } from './env.js';
import { run } from './run.js';

export const SELF = 'dsh-local-plugins';
/** The package this code is running from. */
export const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

const CHECKER = fileURLToPath(new URL('./self-check.mjs', import.meta.url));

/** A new version of Local Plugins goes live only if it can still manage: nothing else could fix it. */
export async function checkSelfRuns(snapshot, log) {
  const home = mkdtempSync(join(tmpdir(), 'lpm-self-'));
  try {
    const r = await run(process.execPath, [CHECKER, snapshot, home], { allowFail: true, timeoutMs: 60_000, env: { DSH_HOME: home } });
    if (r.code !== 0) {
      const reason = r.stderr.split('\n').find((l) => /Error/.test(l))?.trim() ?? `exit ${r.code}`;
      throw new Error(`this change would leave you without a working Local Plugins (${reason}). Nothing was activated; fix it, commit, and Apply again.`);
    }
    log?.('self check ok (the new Local Plugins starts and answers)');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** What `npm pack` would ship from `dir`: package.json and its `files` (`docs/*.md` is the only kind of pattern used). */
function copyPackage(dir, into) {
  const { files = [] } = readJson(join(dir, 'package.json'));
  for (const entry of ['package.json', ...files]) {
    const star = entry.indexOf('*');
    const wanted = star === -1 ? [entry] : readdirSync(join(dir, dirname(entry))).filter((n) => n.endsWith(entry.slice(star + 1))).map((n) => join(dirname(entry), n));
    for (const rel of wanted) {
      if (!existsSync(join(dir, rel))) continue;
      mkdirSync(dirname(join(into, rel)), { recursive: true });
      cpSync(join(dir, rel), join(into, rel), { recursive: true });
    }
  }
}

/**
 * A newer release you installed yourself (`dsh plugin add`) becomes `upstream`. With no
 * commits of yours `local` follows it; with some, Update merges them. Returns whether it did.
 */
export async function followInstalledSelf(env, p, log) {
  const spec = profileSpec(env, SELF);
  if (!spec || spec.startsWith('link:') || p.pending) return false; // a link is our own snapshot, or a developer's
  const installed = join(env.profileDir, 'node_modules', SELF);
  let version;
  try { ({ version } = readJson(join(installed, 'package.json'))); } catch { return false; }
  if (compareVersions(version, p.upstreamVersion) <= 0) return false;
  const repo = env.repoDir(SELF);
  const old = await revParse(repo, 'upstream');
  await commitRelease(repo, SELF, version, (into) => copyPackage(installed, into), log);
  p.upstreamVersion = version;
  if (p.applied) p.ownRelease = version; // your choice of release: never switched back over by itself
  const branch = (await git(repo, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true })).stdout.trim();
  const follow = branch === 'local' && await revParse(repo, 'local') === old && !(await uncommittedFiles(repo)).length;
  if (follow) {
    await git(repo, ['merge', '--ff-only', '-q', 'upstream']);
    if (p.stockSha === old) p.stockSha = await revParse(repo, 'local');
  }
  p.update = follow ? null : { available: true, target: 'upstream', checkedAt: Date.now(), error: null };
  return true;
}

/**
 * The registry entry for Local Plugins, with its repo made from the installed package
 * (no network). Not applied: dsh keeps loading what it already does until you Apply.
 */
export async function createSelfEntry(env, dir, log) {
  const repo = env.repoDir(SELF);
  if (existsSync(repo)) return null; // an earlier repo is adopted by repair(), never overwritten
  const { version } = readJson(join(dir, 'package.json'));
  try {
    await createFromDir(repo, SELF, version, (into) => copyPackage(dir, into), log);
  } catch (err) {
    rmSync(repo, { recursive: true, force: true });
    throw err;
  }
  return {
    name: SELF, kind: 'profile', source: { type: 'npm', name: SELF }, upstreamVersion: version,
    stockSha: await revParse(repo, 'local'),
    originalSpec: env.profilePackageJson().dependencies?.[SELF] ?? 'latest',
    applied: false, deployedSha: null, linkLost: false, disabled: false, deployHistory: [], trustScripts: false, depOverrides: {}, update: null, pending: null, lastError: null,
  };
}
