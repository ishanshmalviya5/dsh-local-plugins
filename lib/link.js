// Wiring dsh to a plugin's stable link (and back to the original).
//
// profile plugin: the profile's package.json dependency becomes
//   "link:<root>/.deployed/<safe>"   via `dsh plugin --profile <p> add …`
// core package:   the package dir inside the dsh install is moved to
//   <root>/.backup/<safe>@<version> and replaced by a symlink to the stable link.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { sameTree, SKIP } from './tree.js';
import { run } from './run.js';
import { redactUrl } from './redact.js';
import { readJson, safeName } from './env.js';
import { compareVersions, npmExtract, npmVersion, gitUrl, isFixture, fixtureTarball } from './sources.js';
import { git, RELEASE_TAG } from './git.js';
import { phase } from './txn.js';
import { explainFsError } from './platform.js';

/** `dsh plugin --profile <profile> <args…>` through the same dsh install that booted us. */
export function dshPlugin(env, args, log) {
  const [file, argv] = dshPluginCommand(env, args);
  return run(file, argv, { cwd: env.profileDir, log, timeoutMs: 10 * 60_000 });
}

function dshPluginCommand(env, args) {
  const file = env.dsh ? process.execPath : 'dsh';
  const pre = env.dsh ? [env.dsh.bin] : [];
  return [file, [...pre, 'plugin', '--profile', env.profile, ...args]];
}

function isSymlinkTo(path, target) {
  try {
    if (!lstatSync(path).isSymbolicLink()) return false;
    return resolve(dirname(path), readlinkSync(path)) === resolve(target);
  } catch { return false; }
}

// ---------- keeping folders that are about to be replaced ----------

/** A path under `.backup` for this package version that nothing occupies yet. */
function freeBackupPath(env, name, version) {
  const base = join(env.backupDir, `${safeName(name)}@${version}`);
  let path = base;
  for (let i = 2; lstatSafe(path); i++) path = `${base}~${i}`;
  return path;
}

/**
 * Anything installed at the profile's node_modules/<name> may hold hand edits, and both
 * pnpm and this plugin replace it. Copy it to `.backup` first, unless it is our own
 * snapshot (or a folder outside the profile, which nothing removes) or already kept.
 */
async function keepInstalled(env, name, log) {
  let real;
  try { real = realpathSync(join(env.profileDir, 'node_modules', name)); } catch { return; }
  if (!real.startsWith(realpathSync(env.profileDir) + sep)) return;
  let version = 'unknown';
  try { version = readJson(join(real, 'package.json')).version; } catch { /* kept anyway */ }
  const prefix = `${safeName(name)}@${version}`;
  const kept = existsSync(env.backupDir) ? readdirSync(env.backupDir).filter((n) => n === prefix || n.startsWith(`${prefix}~`)) : [];
  for (const n of kept) if (await sameTree(real, join(env.backupDir, n))) return;
  const backup = freeBackupPath(env, name, version);
  mkdirSync(env.backupDir, { recursive: true });
  cpSync(real, backup, { recursive: true, verbatimSymlinks: true, filter: (src) => src === real || !SKIP.includes(basename(src)) });
  log?.(`installed copy of ${name} kept at ${backup}`);
}

/**
 * The backup of the original built-in package, for a record that lost it. An older
 * dsh may have left one too: the version of the dsh now installed wins, else the newest.
 */
export function findCoreBackup(env, name) {
  const prefix = `${safeName(name)}@`;
  let dirs = [];
  try { dirs = readdirSync(env.backupDir).filter((n) => n.startsWith(prefix)); } catch { return null; }
  const found = [];
  for (const dir of dirs) {
    const backup = join(env.backupDir, dir);
    try {
      const pkg = readJson(join(backup, 'package.json'));
      if (pkg.name === name && pkg.version) found.push({ backup, originalVersion: pkg.version });
    } catch { /* not a usable backup */ }
  }
  const ours = (b) => Number(b.originalVersion === env.dsh?.version);
  return found.sort((a, b) => ours(b) - ours(a) || compareVersions(b.originalVersion, a.originalVersion) || b.backup.localeCompare(a.backup, 'en', { numeric: true }))[0] ?? null;
}

// ---------- profile plugins ----------

export function profileSpec(env, name) {
  try { return env.profilePackageJson().dependencies?.[name] ?? null; } catch { return null; }
}

export function profileLinked(env, plugin) {
  const spec = profileSpec(env, plugin.name);
  return typeof spec === 'string' && spec.startsWith('link:') && resolve(env.profileDir, spec.slice(5)) === resolve(env.stableLink(plugin.name));
}

/** Does node_modules/<name> itself go through the stable link, so a later deploy reaches it? */
export function installLinked(env, plugin) {
  return isSymlinkTo(join(env.profileDir, 'node_modules', plugin.name), env.stableLink(plugin.name));
}

/**
 * Would dsh load something of ours for this plugin? Looks at dsh itself, not at
 * what the registry says, so nothing that is still referenced gets removed.
 */
export function dshUses(env, plugin) {
  if (plugin.kind === 'core') return coreLinked(env, plugin);
  if (profileLinked(env, plugin) || installLinked(env, plugin)) return true;
  try {
    const real = realpathSync(join(env.profileDir, 'node_modules', plugin.name));
    return real.startsWith(join(realpathSync(env.deployedDir), `${safeName(plugin.name)}@`));
  } catch { return false; }
}

/**
 * Point the profile at the stable link. pnpm may store/resolve the link by
 * realpath (the current snapshot); if so, re-point node_modules/<name> at the
 * stable link ourselves so later deploys only need the link swap.
 */
export async function linkProfile(env, plugin, log) {
  const stable = env.stableLink(plugin.name);
  await keepInstalled(env, plugin.name, log);
  if (!profileLinked(env, plugin)) {
    log?.(`dsh plugin add link:${stable}`);
    await dshPlugin(env, ['add', `link:${stable}`], log);
  }
  const installed = join(env.profileDir, 'node_modules', plugin.name);
  if (!installLinked(env, plugin)) {
    await keepInstalled(env, plugin.name, log);
    rmSync(installed, { recursive: true, force: true });
    mkdirSync(dirname(installed), { recursive: true });
    symlinkSync(stable, installed);
    log?.(`node_modules/${plugin.name} -> stable link`);
  }
}

/**
 * The spec "restore original" installs: exactly what the profile had before we
 * took over (a range, an exact pin, a dist-tag, an alias, a git spec…). Only a
 * missing spec, or one that was already a link, falls back to the latest release.
 */
export function restoreSpec(plugin) {
  const spec = plugin.originalSpec;
  if (typeof spec !== 'string' || !spec.trim() || spec.startsWith('link:')) {
    if (plugin.source?.type === 'git') return null; // unknown: npm's latest could be an unrelated package
    return `${plugin.name}@latest`;
  }
  return `${plugin.name}@${spec.trim()}`;
}

/**
 * The install spec of the plugin's Stock latest release, installed the way you had it:
 * a git install goes to the newest release tag (an explicit pin stays), an npm one to `latest`.
 */
export async function latestStockSpec(env, plugin) {
  const spec = String(plugin.originalSpec ?? '').trim();
  const at = spec.lastIndexOf('#');
  const base = at > 0 ? spec.slice(0, at) : spec;
  // a release tarball address is no git remote; its repo was made from the npm release
  const tarball = /^https?:\/\/[^?#]+\.(tgz|tar\.gz)([?#]|$)/.test(spec);
  const url = /^(link|file):/.test(spec) || tarball ? null : gitUrl(base);
  if (url) {
    if (plugin.source.pin) return restoreSpec(plugin);
    const refs = (await git(env.root, ['ls-remote', '--tags', '--refs', '--', url], { timeoutMs: 60_000 })).stdout;
    const releases = refs.split('\n').map((line) => line.split('refs/tags/')[1]).filter((tag) => RELEASE_TAG.test(tag ?? ''));
    const version = (tag) => RELEASE_TAG.exec(tag)[1];
    const stable = releases.filter((tag) => !version(tag).includes('-'));
    const newest = (stable.length ? stable : releases).sort((a, b) => compareVersions(version(b), version(a)))[0];
    return `${base}${newest ? `#${newest}` : ''}`;
  }
  if (plugin.source.type !== 'npm' && (!spec || spec.startsWith('link:'))) return restoreSpec(plugin);
  if (isFixture(plugin.name)) return `file:${fixtureTarball(plugin.name, await npmVersion(plugin.name, 'latest'))}`;
  const alias = /^npm:(@?[^@]+)/.exec(spec)?.[1];
  return `${plugin.name}@${alias ? `npm:${alias}@latest` : 'latest'}`;
}

/** `stock`: install the latest release instead of what you had before. */
export async function unlinkProfile(env, plugin, log, { stock = false } = {}) {
  const spec = stock ? await latestStockSpec(env, plugin) : restoreSpec(plugin);
  if (!spec) {
    const installed = profileSpec(env, plugin.name);
    if (installed && !installed.startsWith('link:')) { log?.('original already in place'); return; }
    throw Object.assign(new Error(`the original install spec of ${plugin.name} is not recorded, and npm's "${plugin.name}@latest" may be a different package. Install the original yourself with: dsh plugin --profile ${env.profile} add <its git or npm spec> (your repo's origin is ${redactUrl(plugin.source.url)}). Nothing was changed.`), { status: 409 });
  }
  await keepInstalled(env, plugin.name, log);
  log?.(`dsh plugin add ${spec}`);
  await dshPlugin(env, ['add', spec], log);
}

/** Take a profile plugin out of dsh (pnpm remove). The local repo and snapshots stay. */
export async function removeFromProfile(env, plugin, log) {
  await keepInstalled(env, plugin.name, log);
  if (profileSpec(env, plugin.name) !== null) {
    log?.(`dsh plugin remove ${plugin.name}`);
    await dshPlugin(env, ['remove', plugin.name], log);
  }
  rmSync(join(env.profileDir, 'node_modules', plugin.name), { recursive: true, force: true });
}

/**
 * removeFromProfile() that blocks until it is done, for a plugin that kills dsh as soon as
 * anything else may run. Only for our own link: a folder installed in the profile may hold
 * hand edits, which are copied first (that needs removeFromProfile). Returns whether it did it.
 */
export function removeFromProfileNow(env, plugin, log) {
  const installed = join(env.profileDir, 'node_modules', plugin.name);
  try {
    if (realpathSync(installed).startsWith(realpathSync(env.profileDir) + sep)) return false;
  } catch { /* nothing installed */ }
  log?.(`dsh plugin remove ${plugin.name}`);
  const [file, argv] = dshPluginCommand(env, ['remove', plugin.name]);
  execFileSync(file, argv, { cwd: env.profileDir, stdio: 'pipe', timeout: 2 * 60_000 });
  rmSync(installed, { recursive: true, force: true });
  return true;
}

// ---------- core packages ----------

export function coreLinked(env, plugin) {
  return isSymlinkTo(plugin.core.path, env.stableLink(plugin.name));
}

export function moveDir(from, to) {
  try {
    renameSync(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    rmSync(from, { recursive: true, force: true });
  }
}

/** Save the package's private nested node_modules (rare) so snapshots can use them. */
export function preserveNested(env, plugin, log) {
  const nestedSrc = join(plugin.core.path, 'node_modules');
  const nestedDst = join(env.root, '.nested', safeName(plugin.name));
  rmSync(nestedDst, { recursive: true, force: true });
  if (existsSync(nestedSrc) && !lstatSync(plugin.core.path).isSymbolicLink()) {
    mkdirSync(dirname(nestedDst), { recursive: true });
    cpSync(nestedSrc, nestedDst, { recursive: true, verbatimSymlinks: true });
    plugin.core.nested = nestedDst;
    log?.('preserved nested node_modules');
  } else {
    plugin.core.nested = null;
  }
}

/** Replace the core package dir with a symlink to the stable link (backing up the original). */
export function linkCore(env, plugin, log, { env: txnEnv, txn } = {}) {
  const { path } = plugin.core;
  if (coreLinked(env, plugin)) return;
  const st = lstatSafe(path);
  if (st?.isSymbolicLink()) unlinkSync(path);
  else if (st) {
    const version = readJson(join(path, 'package.json')).version;
    const backup = freeBackupPath(env, plugin.name, version);
    mkdirSync(env.backupDir, { recursive: true });
    try { moveDir(path, backup); } catch (err) { throw explainFsError(err, 'moving the original dsh package to a backup', path); }
    plugin.core.backup = backup;
    plugin.core.originalVersion = version;
    log?.(`original moved to ${backup}`);
    // the original now lives only in the backup: journal it so recovery can put it back
    if (txn) phase(txnEnv, txn, 'core-backup', { backup, originalVersion: version });
  }
  try { symlinkSync(env.stableLink(plugin.name), path); } catch (err) { throw explainFsError(err, 'linking the built-in dsh package', path); }
  log?.(`${path} -> stable link`);
}

/** The version of a built-in package that the installed dsh ships. */
function shippedVersion(env, name) {
  for (const root of [env.dsh?.root, env.coreLocation('@deepseek-ai/dsh-base')?.path]) {
    try {
      const range = readJson(join(root, 'package.json')).dependencies?.[name];
      if (range) return range;
    } catch { /* not there */ }
  }
  return env.dsh?.version ?? null;
}

/**
 * Put back the built-in package the installed dsh ships. A new dsh brings its own folder;
 * only when our link is still there is that release fetched (the backup is of the old dsh).
 */
export async function stockCore(env, plugin, log) {
  await unlinkCore(env, { name: plugin.name, core: { path: plugin.core.path, backup: null, originalVersion: shippedVersion(env, plugin.name) } }, log);
}

/**
 * Put the original package dir back (from backup, else re-extract from npm). The
 * replacement is built beside the link first, so a failure (offline, no usable
 * backup) leaves dsh the package it has now.
 */
export async function unlinkCore(env, plugin, log) {
  const { path, backup, originalVersion } = plugin.core;
  if (!lstatSafe(path)?.isSymbolicLink()) { log?.('original already in place'); return; }
  const useBackup = Boolean(backup) && existsSync(join(backup, 'package.json'));
  if (!useBackup && !originalVersion) {
    throw new Error(`there is no backup of the original ${plugin.name} and its version is not recorded, so nothing was changed: dsh still uses your version. Reinstall dsh to get the original back.`);
  }
  const staged = join(dirname(path), `.${basename(path)}.lpm-restore-${process.pid}`);
  rmSync(staged, { recursive: true, force: true });
  try {
    if (useBackup) cpSync(backup, staged, { recursive: true, verbatimSymlinks: true });
    else {
      mkdirSync(staged, { recursive: true });
      await npmExtract(plugin.name, originalVersion, staged, log);
    }
    unlinkSync(path);
    renameSync(staged, path);
  } finally {
    rmSync(staged, { recursive: true, force: true });
  }
  if (useBackup) rmSync(backup, { recursive: true, force: true });
  log?.(useBackup ? `restored original from ${backup}` : `re-extracted ${plugin.name}@${originalVersion} from npm`);
  plugin.core.backup = null;
}

function lstatSafe(p) {
  try { return lstatSync(p); } catch { return null; }
}

/**
 * Install dependency overrides into the dsh install's node_modules
 * (what ~/.dsh/pin-pi-ai-latest.sh did by hand). npm runs with the original
 * package dir in place so it never "repairs" our symlink.
 */
export async function applyCoreDepOverrides(env, plugin, log) {
  const overrides = Object.entries(plugin.depOverrides ?? {});
  if (!overrides.length) return;
  const cwd = dirname(plugin.core.nodeModules);
  const wanted = [];
  for (const [dep, range] of overrides) {
    const target = await npmVersion(dep, range, log);
    let have = null;
    try { have = readJson(join(plugin.core.nodeModules, dep, 'package.json')).version; } catch { /* missing */ }
    if (have === target) log?.(`${dep} already ${target}`);
    else wanted.push(`${dep}@${target}`);
  }
  if (!wanted.length) return;
  const wasLinked = coreLinked(env, plugin);
  if (wasLinked) await unlinkCore(env, plugin, log);
  try {
    log?.(`npm install --no-save ${wanted.join(' ')} (in ${cwd})`);
    await run('npm', ['install', '--no-save', '--no-package-lock', '--no-audit', '--no-fund', ...wanted], { cwd, log, timeoutMs: 10 * 60_000 });
  } finally {
    if (wasLinked) linkCore(env, plugin, log);
  }
}
