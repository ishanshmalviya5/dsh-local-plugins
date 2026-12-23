// Everything the UI can ask for. Mutating actions take a `log` and are run by
// the ops queue; read-only ones (state, installed, commits, agentDraft) are direct.
import { cpSync, existsSync, lstatSync, readdirSync, readFileSync, rmSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { loadRegistry, saveRegistry, backupBeforeMigration, RegistryError, rebuildRegistry, orphanEntries } from './registry.js';
import { createEnv } from './env.js';
import { git, revParse, isAncestor, statusLines, commitAll, uncommittedFiles, conflictedFiles, filesWithMarkers, lsRemoteOk, latestReleaseTag } from './git.js';
import { createFromGit, createFromNpm, overlayInstalled, overlayEdits, commitNpmRelease, recentCommits } from './repo.js';
import { compareVersions, gitUrl, looksLikeGit, npmVersion, isFixture, fixtureTarball, npmPublisher, npmExtract, parseGitInput, parseNpmInput, isExactVersion, inspectPackage, assertPackageName, assertSpec, assertGitLocation } from './sources.js';
import { deployCommit, currentSnapshot, prepareSnapshot, planPrune, pruneSnapshots, removeAllSnapshots, DEFAULT_KEEP_SNAPSHOTS } from './deploy.js';
import { linkProfile, unlinkProfile, removeFromProfile, profileLinked, installLinked, linkCore, unlinkCore, stockCore, coreLinked, profileSpec, preserveNested, applyCoreDepOverrides, dshUses, findCoreBackup } from './link.js';
import { readJson, safeName } from './env.js';
import { createGitInspector, isDirty, localHead } from './gitstate.js';
import { mapLimit } from './pool.js';
import { beginTxn, endTxn, phase, faultPoint, isCrash } from './txn.js';
import { sweepStale, recoverInterrupted, reconcile, addNotice, snapshotSha, secureDirs, adoptLegacySnapshots, orphanWorktrees, recordLive } from './recovery.js';
import { noteBoot, markHealthy, markCleanExit, revertCrashed, startProbation, takeOut } from './health.js';
import { currentProblems } from './problems.js';
import { deriveStatus, assertAllowed } from './status.js';
import { API_VERSION } from './contract.js';
import { redact, redactUrl, hasUrlPassword, PLAINTEXT_SECRET_WARNING } from './redact.js';
import { installUndo, undoScript } from './emergency.js';
import { run } from './run.js';
import { createAgentDraft } from './agent-drafts.js';
import { SELF, createSelfEntry, followInstalledSelf, checkSelfRuns } from './self.js';
import { createFeatureDraft } from './feature-drafts.js';
import { createReapplyDraft } from './reapply-draft.js';
import { discardFeatureCapture, listFeatures, loadSelectedFeatures, pendingWorkSession, publishFeatureCapture, recordWorkSession as recordFeatureWorkSession, stageFeatureCapture } from './features.js';

const HISTORY_MAX = 20;
const CLAIM_MS = 5 * 60_000;
/** An agent has this repo, or a click is on its way to starting one. */
const reapplyBusy = (r) => r?.status === 'running' || (r?.status === 'starting' && Date.now() - r.preparedAt < CLAIM_MS);
/** Is the dsh that started an agent still there? Its agents die with it. */
const processGone = (pid) => { try { process.kill(pid, 0); return false; } catch (err) { return err.code === 'ESRCH'; } };

const UPDATE_BRANCH = 'lpm-update';
const LISTED_FILES = 20;
/** Changes every process start; the client reloads after a restart once it sees a new one. */
const BOOT_ID = `${process.pid}-${Date.now()}`;

function fail(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const CHECK_CONCURRENCY = 4;
const STATE_GIT_CONCURRENCY = 4;

/** git/OS text for "the network is not there", as opposed to a broken, moved or deleted origin. */
const OFFLINE_RE = /Could not resolve host|Temporary failure in name resolution|Name or service not known|Network is unreachable|Connection (reset|timed out|refused)|RPC failed|early EOF|The remote end hung up/i;

/**
 * Run `fn`, retrying a transient network failure (DNS not up yet, a dropped connection).
 * The startup check fires seconds after boot — often before DNS resolves — and one
 * attempt used to leave every git origin marked as an unreachable error until the next
 * manual check. A genuine failure (origin gone, auth refused) is not retried.
 */
async function withNetworkRetry(fn, { attempts = 3, delays = [1000, 3000] } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const transient = err.code === 'COMMAND_TIMEOUT' || OFFLINE_RE.test(String(err.message));
      if (!transient || i >= attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, delays[Math.min(i, delays.length - 1)]));
    }
  }
}

/** `selfDir`: the installed package of Local Plugins, to list it as a local plugin (see lib/self.js). */
export function createManager(env, { readSession, selfDir } = {}) {
  const ttl = Number(process.env.LPM_GIT_CACHE_TTL_MS);
  const inspector = createGitInspector(env, Number.isFinite(ttl) && process.env.LPM_GIT_CACHE_TTL_MS !== undefined ? { ttlMs: ttl } : {});
  const within = (root, p) => { const r = resolve(root); const x = resolve(String(p)); return x === r || x.startsWith(r + sep); };

  /**
   * The registry file is data a user (or a bug) can edit; destructive operations must not
   * trust the paths in it. Entries whose paths leave the places this plugin manages are
   * quarantined (kept, but never acted on).
   */
  function pathProblems(name, p) {
    const bad = [];
    try { assertPackageName(name); } catch { bad.push('the plugin name is not a valid npm package name'); }
    if (p.kind === 'core') {
      const nm = resolve(p.core.nodeModules);
      if (resolve(p.core.path) !== join(nm, name)) bad.push(`core.path ${p.core.path} is not <node_modules>/${name}`);
      const known = env.dsh ? env.coreLocation(name) : null;
      if (known && resolve(known.nodeModules) !== nm) bad.push(`core.nodeModules ${p.core.nodeModules} is not where dsh resolves ${name} (${known.nodeModules})`);
      if (p.core.backup && !within(env.backupDir, p.core.backup)) bad.push(`core.backup ${p.core.backup} is outside ${env.backupDir}`);
      if (p.core.nested && !within(join(env.root, '.nested'), p.core.nested)) bad.push(`core.nested ${p.core.nested} is outside ${join(env.root, '.nested')}`);
    }
    if (p.pending?.worktree && !within(env.workDir, p.pending.worktree)) bad.push(`pending.worktree ${p.pending.worktree} is outside ${env.workDir}`);
    return bad;
  }

  function load() {
    const reg = loadRegistry(env.registryFile);
    for (const [name, p] of Object.entries(reg.plugins)) {
      const problems = pathProblems(name, p);
      if (problems.length) {
        reg.quarantine[name] = { entry: p, problems, at: Date.now() };
        delete reg.plugins[name];
      }
    }
    return reg;
  }
  const save = (reg) => saveRegistry(env.registryFile, reg);

  function getPlugin(reg, name) {
    const p = reg.plugins[name];
    if (!p) throw fail(`${name} is not tracked by Local Plugins. Add or migrate it first; nothing was changed.`, 404);
    return p;
  }

  /**
   * Load → mutate one plugin → save (errors are recorded on the plugin).
   * `fn(p, reg, after)` may push callbacks onto `after`; they run once the registry
   * is saved (journal entries are closed there, so a crash before the save is detectable).
   * A simulated crash skips everything, exactly like a dead process would.
   */
  async function withPlugin(name, fn) {
    const reg = load();
    const p = getPlugin(reg, name);
    const updateBefore = JSON.stringify(p.update ?? null);
    const after = [];
    let crashed = false;
    try {
      const result = await fn(p, reg, after);
      faultPoint('registry');
      p.lastError = null;
      return result;
    } catch (err) {
      if (isCrash(err)) { crashed = true; throw err; }
      p.lastError = redact(err.message);
      throw err;
    } finally {
      if (!crashed) {
        // merge: this plugin + top-level flags, so concurrent badge updates survive
        const fresh = load();
        // a quiet update check may have refreshed the badge while we ran; keep it unless this op changed it
        if (JSON.stringify(p.update ?? null) === updateBefore && fresh.plugins[name]) p.update = fresh.plugins[name].update ?? null;
        fresh.plugins[name] = p;
        fresh.restartNeeded = reg.restartNeeded;
        fresh.dshVersion = reg.dshVersion;
        if (reg.notices) fresh.notices = reg.notices;
        save(fresh);
        for (const fnAfter of after) fnAfter(); // the registry now matches reality, so the journal entries can close
      }
    }
  }

  /** Remember who/what the user trusted: the npm publisher account, or the git origin URL. */
  async function grantTrust(p) {
    p.trustScripts = true;
    p.trustedOrigin = p.source.type === 'git' ? p.source.url : null;
    p.trustedPublisher = p.source.type === 'npm' && p.kind === 'profile' ? await npmPublisher(p.source.name, p.upstreamVersion).catch(() => null) : null;
  }

  /** "Always allow" only holds while the publisher (npm) or origin (git) is the one the user approved. */
  async function trustHolds(p, log) {
    if (!p.trustScripts) return false;
    if (p.source.type === 'git') {
      const ok = p.trustedOrigin === p.source.url;
      if (!ok) log?.(`${p.name}: origin changed since you allowed scripts — asking again`);
      return ok;
    }
    if (p.kind !== 'profile') return true;
    const now = await npmPublisher(p.source.name, p.upstreamVersion).catch(() => null);
    const ok = now === (p.trustedPublisher ?? null);
    if (!ok) log?.(`${p.name}: publisher is now ${now ?? 'unknown'} (you allowed ${p.trustedPublisher ?? 'unknown'}) — asking again`);
    return ok;
  }

  /**
   * A "Deploy features" session of an earlier version left the repo on its replay
   * branch, where Commit would write and Update could not merge: go back to `local`.
   * Uncommitted edits there belong to that branch, so they are never carried over.
   */
  async function returnToLocal(name, log) {
    const dir = env.repoDir(name);
    const branch = (await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'], { allowFail: true })).stdout.trim();
    if (!branch.startsWith('lpm-feature-replay-')) return;
    const files = await uncommittedFiles(dir);
    if (files.length) throw uncommitted(`${name} is on the branch ${branch} of a Deploy features session, with uncommitted edits in: ${listed(files)}. Commit them there or set them aside (git stash push -u), run git switch local, then try again. Nothing was changed.`);
    await git(dir, ['switch', '-q', 'local']);
    log?.(`${name}: switched from ${branch} back to local`);
  }

  const listed = (files) => `${files.slice(0, LISTED_FILES).join(', ')}${files.length > LISTED_FILES ? ` and ${files.length - LISTED_FILES} more` : ''}`;
  const uncommitted = (message) => Object.assign(fail(message, 409), { code: 'UNCOMMITTED_EDITS' });

  /** ADR 0001: no action commits your files. It names them and stops; `next` says what to do. */
  async function requireClean(name, next = 'Commit them (the Commit button on the plugin card), then try again.') {
    await returnToLocal(name);
    const files = await uncommittedFiles(env.repoDir(name));
    if (files.length) throw uncommitted(`${name} has uncommitted edits in: ${listed(files)}. ${next} Nothing was changed.`);
  }

  // ---------- add / migrate ----------

  function assertNew(reg, name) {
    if (reg.plugins[name]) throw fail(`${name} is already tracked, so it was not added again. Nothing was changed.`);
    if (existsSync(env.repoDir(name))) throw fail(`A folder for ${name} already exists at ${env.repoDir(name)} (from an earlier add, or moved back from the trash). Run "Repair installation" to track it, or move the folder away and try again. Nothing was changed.`);
  }

  /**
   * A git-origin plugin's hand edits. A registry spec was installed from the npm tarball,
   * which tells edits apart from publishing differences; a git or file spec has no such copy.
   */
  async function captureEdits(dir, spec, pkg, installed, log) {
    const tmp = await mkdtemp(join(tmpdir(), 'lpm-pristine-'));
    try {
      let pristine = null;
      if (spec.startsWith('npm:') || !/[:/]/.test(spec)) {
        try {
          await npmExtract(pkg.name, pkg.version, tmp, log);
          pristine = tmp;
        } catch (err) {
          log(`warning: the published ${pkg.name}@${pkg.version} could not be fetched (${redact(err.message)}); keeping every file that differs from git`);
        }
      }
      await overlayEdits(dir, installed, pristine, log);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }

  /** The git address and `#ref` of an install spec that names one, else null. A named ref is followed or refused. */
  function installedRef(name, spec) {
    const i = spec.lastIndexOf('#');
    const url = i > 0 ? gitUrl(spec.slice(0, i)) : null;
    if (!url) return null;
    try {
      return { url, ref: parseGitInput(spec).ref };
    } catch {
      throw fail(`${name} was installed from git at "${redactUrl(spec.slice(i + 1))}", which is not a tag, branch or commit that Local Plugins can follow. Reinstall it at one, or migrate it from npm instead. Nothing was changed.`);
    }
  }

  /** Kept in the repo too, so that a registry rebuild can still Unlink to the real original. */
  const recordSpec = (name, spec) => git(env.repoDir(name), ['config', 'lpm.originalSpec', spec]);

  async function migrate({ name, origin = 'auto' }, log) {
    assertPackageName(name);
    const reg = load();
    assertNew(reg, name);
    const dir = env.repoDir(name);
    const spec = env.profilePackageJson().dependencies?.[name];
    let plugin;
    let overwritable = []; // hand edits that a build at Apply may overwrite
    try {
      if (spec) {
        if (spec.startsWith('link:')) throw fail(`${name} is a linked development copy (${spec}), not an installed release, so it cannot be migrated. Nothing was changed.`);
        const installed = join(env.profileDir, 'node_modules', name);
        const pkg = readJson(join(installed, 'package.json'));
        let url = null;
        const at = origin !== 'npm' ? installedRef(name, spec) : null;
        if (origin !== 'npm') {
          const candidate = at?.url ?? gitUrl(spec) ?? gitUrl(pkg.repository);
          if (candidate && await lsRemoteOk(candidate)) url = candidate;
          else if (origin === 'git' || at) throw fail(`Could not reach a git repository for ${name}. Check your connection, or migrate it from npm instead. Nothing was changed.`);
        }
        if (url) {
          log(`origin: git ${url}`);
          const { branch, sha, pin } = await createFromGit(dir, url, { version: pkg.version, log, ref: at?.ref });
          await captureEdits(dir, spec, pkg, installed, log);
          if (readJson(join(dir, 'package.json')).scripts?.build) overwritable = (await git(dir, ['diff', '--name-only', 'upstream', 'local'])).stdout.split('\n').filter(Boolean);
          plugin = { kind: 'profile', source: { type: 'git', url, branch, ...(pin ? { pin: { ...pin, sha } } : {}) }, upstreamVersion: sha };
        } else {
          log(`origin: npm ${name}@${pkg.version}`);
          await createFromNpm(dir, name, pkg.version, log);
          await overlayInstalled(dir, installed, log);
          plugin = { kind: 'profile', source: { type: 'npm', name }, upstreamVersion: pkg.version };
        }
        plugin.originalSpec = spec;
        await recordSpec(name, spec);
      } else {
        const loc = env.coreLocation(name);
        if (!loc) throw fail(`${name} is not installed in this dsh profile and is not a built-in dsh package. Check the name; nothing was changed.`);
        if (lstatSync(loc.path).isSymbolicLink()) throw fail(`${loc.path} is already a symlink (something else manages it), so it cannot be migrated. Nothing was changed.`);
        const version = readJson(join(loc.path, 'package.json')).version;
        log(`core package ${name}@${version} at ${loc.path}`);
        await createFromNpm(dir, name, version, log);
        await overlayInstalled(dir, loc.path, log);
        plugin = { name, kind: 'core', source: { type: 'npm', name }, upstreamVersion: version, core: { path: loc.path, nodeModules: loc.nodeModules } };
        preserveNested(env, plugin, log);
      }
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      throw err;
    }
    const r2 = load();
    if (hasUrlPassword(plugin.originalSpec) || hasUrlPassword(plugin.source.url)) log(`warning: ${PLAINTEXT_SECRET_WARNING}`);
    r2.plugins[name] = { name, applied: false, deployedSha: null, linkLost: false, trustScripts: false, depOverrides: {}, update: null, pending: null, lastError: null, ...plugin };
    if (overwritable.length) {
      const message = `${name} builds itself at Apply, and the build may overwrite your hand edits to built files. These differ from the original: ${listed(overwritable)}. Check them after Apply and move such a change into the source; your edited copy stays in the repo's history.`;
      log(`warning: ${message}`);
      addNotice(r2, { kind: 'build-overwrite', plugin: name, title: `Apply may overwrite hand edits in ${name}`, message });
    }
    save(r2);
    return { name };
  }

  async function addNew({ input }, log) {
    input = String(input ?? '').trim();
    if (!input) throw fail('Enter an npm package name (name, name@1.2.3, name@tag) or a git address (https://…, github:owner/repo, git@host:owner/repo, optionally ending in #tag, #branch or #commit).');
    if (input.startsWith('-')) throw fail('That looks like a command-line option, not a package name or git address. Nothing was changed.');
    if (looksLikeGit(input)) {
      const { location, ref } = parseGitInput(input);
      const url = assertGitLocation(gitUrl(location) ?? location);
      if (hasUrlPassword(url)) log(`warning: ${PLAINTEXT_SECRET_WARNING}`);
      const tmp = join(env.root, `.adding-${Date.now()}`);
      mkdirSync(env.root, { recursive: true });
      try {
        const { branch, sha, pin } = await createFromGit(tmp, url, { log, ref });
        const info = inspectPackage(tmp);
        for (const wn of info.warnings) log(`warning: ${wn}`);
        const name = assertPackageName(info.name);
        const reg = load(); // read after the slow clone, so concurrent badge updates survive
        assertNew(reg, name);
        renameSync(tmp, env.repoDir(name));
        const originalSpec = (input.startsWith('github:') ? location : /^(https?|file|ssh):/.test(url) ? `git+${url}` : url) + (ref ? `#${ref}` : '');
        await recordSpec(name, originalSpec);
        reg.plugins[name] = { name, kind: 'profile', source: { type: 'git', url, branch, ...(pin ? { pin: { ...pin, sha } } : {}) }, upstreamVersion: sha, originalSpec, applied: false, deployedSha: null, linkLost: false, trustScripts: false, depOverrides: {}, update: null, pending: null, lastError: null };
        save(reg);
        return { name };
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    }
    const { name: parsedName, spec } = parseNpmInput(input);
    const name = assertPackageName(parsedName);
    if (spec) assertSpec(spec);
    assertNew(load(), name);
    const version = await npmVersion(name, spec ?? 'latest', log);
    try {
      await createFromNpm(env.repoDir(name), name, version, log);
      const { warnings } = inspectPackage(env.repoDir(name), { expectName: name });
      for (const wn of warnings) log(`warning: ${wn}`);
    } catch (err) {
      rmSync(env.repoDir(name), { recursive: true, force: true }); // nothing half-added
      throw err;
    }
    const originalSpec = isFixture(name) ? `file:${fixtureTarball(name, version)}` : (spec ?? 'latest');
    await recordSpec(name, originalSpec);
    const reg = load(); // read after the slow download, so concurrent badge updates survive
    reg.plugins[name] = { name, kind: 'profile', source: { type: 'npm', name, ...(spec ? { spec } : {}) }, upstreamVersion: version, originalSpec, applied: false, deployedSha: null, linkLost: false, trustScripts: false, depOverrides: {}, update: null, pending: null, lastError: null };
    save(reg);
    return { name };
  }

  // ---------- updates ----------

  async function checkOne(p, log) {
    const dir = env.repoDir(p.name);
    let available = false;
    let target = null;
    let warning = null;
    let rewritten = false;
    if (p.source.type === 'git') {
      // Git origins follow release tags (newest stable vX.Y.Z), not unreleased commits on the
      // default branch; a repo with no release tags falls back to its default-branch tip.
      // `source.track: 'branch'` follows the tip. An explicit pin (url#tag | #branch | #commit)
      // is never reinterpreted: a tag/commit does not move, a branch follows only itself.
      try {
        // --prune-tags: a release tag deleted in the origin must not stay "the newest release" in our clone
        await withNetworkRetry(() => git(dir, ['fetch', '-q', '--tags', '--force', '--prune', '--prune-tags', 'origin'], { log, timeoutMs: 2 * 60_000 }));
      } catch (err) {
        // Being offline is a normal state, not a broken plugin: it gets its own code so the
        // caller can show a soft notice and keep the last good result instead of a red error.
        const lastLine = redact(String(err.message).split('\n').slice(-1)[0]);
        if (OFFLINE_RE.test(lastLine)) {
          throw Object.assign(new Error(`no network right now, so ${redactUrl(p.source.url)} could not be reached (${lastLine}); the last known state is kept and the check is retried. Nothing was changed.`), { code: 'ORIGIN_OFFLINE' });
        }
        throw Object.assign(new Error(`cannot reach the origin ${redactUrl(p.source.url)}: ${lastLine}. Nothing was changed.`), { code: 'ORIGIN_UNREACHABLE' });
      }
      const pin = p.source.pin;
      const up = await revParse(dir, 'upstream');
      let ref;
      if (pin?.kind === 'commit') {
        ref = null;
      } else if (pin?.kind === 'tag') {
        const now = await revParse(dir, `refs/tags/${pin.ref}`);
        if (!now) throw Object.assign(new Error(`the pinned tag ${pin.ref} no longer exists in the origin; your pinned copy is unchanged`), { code: 'GIT_TAG_DELETED' });
        if (pin.sha && now !== pin.sha) warning = `the tag ${pin.ref} was moved in the origin (now ${now.slice(0, 12)}); staying on ${pin.sha.slice(0, 12)} because it is pinned`;
        ref = null;
      } else if (pin?.kind === 'branch') {
        ref = `refs/remotes/origin/${pin.ref}`;
        if (!(await revParse(dir, ref))) throw Object.assign(new Error(`the pinned branch ${pin.ref} no longer exists in the origin; your copy is unchanged`), { code: 'GIT_BRANCH_DELETED' });
      } else {
        const release = p.source.track === 'branch' ? null : await latestReleaseTag(dir, compareVersions);
        ref = release ? `refs/tags/${release.tag}` : `origin/${p.source.branch}`;
        target = release ? release.tag : null;
      }
      if (ref) {
        const tip = await revParse(dir, ref);
        available = Boolean(tip && tip !== up && !(await isAncestor(dir, tip, 'upstream')));
        rewritten = available && !(await isAncestor(dir, 'upstream', tip));
        if (rewritten) warning = 'the origin rewrote its history (force-push); merging may conflict — your local work is safe and can be aborted';
        target = target ?? tip;
      }
    } else if (p.kind === 'core') {
      // Core packages follow the version bundled with the installed dsh: only
      // a real (non-symlink) dir at the core path can carry a newer one.
      let stat = null;
      try { stat = lstatSync(p.core.path); } catch { /* missing */ }
      if (!stat) {
        throw Object.assign(new Error(`link lost: ${p.core.path} is missing (was dsh reinstalled?) — use Reapply all`), { missingCore: true });
      }
      if (!coreLinked(env, p) && !stat.isSymbolicLink()) {
        const v = readJson(join(p.core.path, 'package.json')).version;
        if (compareVersions(v, p.upstreamVersion) > 0) { available = true; target = v; }
      }
    } else {
      // an exact version never moves; a range or dist-tag (or none = latest) is followed
      if (!isExactVersion(p.source.spec)) {
        const latest = await npmVersion(p.source.name, p.source.spec ?? 'latest', log);
        if (compareVersions(latest, p.upstreamVersion) > 0) { available = true; target = latest; }
      }
    }
    // An aborted update leaves upstream ahead of local: still pending.
    if (!available && !(await isAncestor(dir, 'upstream', 'local'))) { available = true; target = target ?? 'upstream'; }
    p.update = { available, target, checkedAt: Date.now(), error: null, ...(warning ? { warning } : {}), ...(rewritten ? { rewritten } : {}) };
    log?.(`${p.name}: ${available ? `update available (${String(target).slice(0, 12)})` : 'up to date'}`);
  }

  /**
   * Check every (or the named) origin. Works on copies and merges only the
   * `update` badges into a freshly loaded registry, so the quiet startup check
   * can run beside a user operation without blocking or clobbering it.
   */
  async function checkUpdates({ names } = {}, log) {
    const snapshot = load();
    const list = names?.length ? names.map((n) => getPlugin(snapshot, n)) : Object.values(snapshot.plugins);
    const results = {};
    // what each entry looked like when we started; an op that changes any of it while we run wins (see merge below)
    const fingerprint = (q) => JSON.stringify([q.pending?.worktree ?? null, q.upstreamVersion ?? null, q.update ?? null]);
    const started = Object.fromEntries(list.map((p) => [p.name, fingerprint(p)]));
    // a few origins at a time: one slow or dead remote (30 s ls-remote timeout) no longer holds up all the others
    await mapLimit(list, CHECK_CONCURRENCY, async (p) => {
      const copy = structuredClone(p);
      try { await checkOne(copy, log); } catch (err) {
        // A network outage is not a fault of this plugin: keep the `available`/`target` of
        // the last good check and record only the soft `offline` flag, so an outage cannot
        // hide an update the user already has waiting, nor paint every card red.
        const offline = err.code === 'ORIGIN_OFFLINE';
        copy.update = {
          ...(copy.update ?? {}),
          checkedAt: Date.now(),
          error: offline ? null : redact(err.message),
          offline: offline ? redact(err.message) : null,
        };
        log?.(`${p.name}: ${offline ? 'offline, check skipped' : `check failed: ${err.message}`}`);
      }
      results[p.name] = copy.update;
    });
    const reg = load();
    // A check result describes the repo as it was when the check read it. If an op (update, abort, finish, ...)
    // touched the entry meanwhile, the result is stale and must not overwrite what the op recorded.
    for (const [n, update] of Object.entries(results)) {
      const cur = reg.plugins[n];
      if (cur && !cur.pending && fingerprint(cur) === started[n]) cur.update = update;
    }
    save(reg);
    return { checked: list.length, offline: Object.values(results).some((u) => u?.offline) };
  }

  async function cleanupWork(p) {
    const dir = env.repoDir(p.name);
    const work = join(env.workDir, safeName(p.name));
    rmSync(join(work, 'node_modules'), { recursive: true, force: true });
    await git(dir, ['worktree', 'remove', '--force', work], { allowFail: true });
    rmSync(work, { recursive: true, force: true });
    await git(dir, ['worktree', 'prune'], { allowFail: true });
    await git(dir, ['branch', '-q', '-D', UPDATE_BRANCH], { allowFail: true });
  }

  /** Move `upstream` to the new origin state (npm release commit or git tip). */
  async function advanceUpstream(p, log) {
    const dir = env.repoDir(p.name);
    const target = p.update?.target;
    if (!target || target === 'upstream') return;
    if (p.source.type === 'git') {
      const sha = await revParse(dir, target); // a release tag name, or a branch-tip sha
      await git(dir, ['branch', '-q', '-f', 'upstream', sha]);
      p.upstreamVersion = target;
      log(`upstream -> ${target}${target === sha ? '' : ` (${sha.slice(0, 12)})`}`);
    } else {
      await commitNpmRelease(dir, p.source.name, target, log);
      p.upstreamVersion = target;
    }
  }

  /** Resolve the newest release and advance only `upstream` before a squash. */
  async function prepareSquash(p, log) {
    if (p.pending) throw fail(`${p.name} has an unfinished update. Finish or abort it before cleaning up the history. Nothing was changed.`, 409);
    await returnToLocal(p.name, log);
    await checkOne(p, log);
    if (p.update?.available) await advanceUpstream(p, log);
    p.update = { ...p.update, available: false };
    log(`${p.name}: upstream refreshed (${p.upstreamVersion})`);
    return { upstreamVersion: p.upstreamVersion };
  }

  async function prepareFeatures(p, log) {
    if (p.pending) throw fail(`${p.name} has an unfinished update. Finish or abort it before replaying features. Nothing was changed.`, 409);
    await returnToLocal(p.name, log);
    await checkOne(p, log);
    if (p.update?.available) await advanceUpstream(p, log);
    const upstreamApplied = await isAncestor(env.repoDir(p.name), 'upstream', 'local');
    p.update = {
      ...p.update,
      available: !upstreamApplied,
      target: upstreamApplied ? p.update?.target ?? null : p.upstreamVersion,
      error: null,
      checkedAt: Date.now(),
    };
    log(`${p.name}: feature replay base refreshed (${p.upstreamVersion}); ${upstreamApplied ? 'local already contains upstream' : 'local still needs an update'}`);
    return { upstreamVersion: p.upstreamVersion, updateAvailable: p.update.available };
  }

  /**
   * Merge upstream into `local` in a separate worktree. Clean → fast-forward
   * `local` (never deploys: Apply does). Conflict → keep the worktree pending.
   */
  async function updatePlugin(p, log, { allowScripts = false, alwaysAllow = false, } = {}) {
    assertAllowed(p, 'update');
    await requireClean(p.name);
    if (alwaysAllow) await grantTrust(p);
    allowScripts = allowScripts || await trustHolds(p, log);
    if (p.pending) throw fail(`${p.name} has an unfinished update — finish or abort it first`);
    const dir = env.repoDir(p.name);
    await checkOne(p, log);
    if (!p.update.available) return { status: 'up-to-date' };
    await advanceUpstream(p, log);
    const work = join(env.workDir, safeName(p.name));
    await cleanupWork(p);
    mkdirSync(env.workDir, { recursive: true });
    await git(dir, ['worktree', 'add', '-q', '-B', UPDATE_BRANCH, work, 'local']);
    const m = await git(work, ['merge', '--no-edit', '-m', `merge upstream ${String(p.update.target).slice(0, 12)}`, 'upstream'], { allowFail: true, log });
    if (m.code !== 0) {
      const conflicts = await conflictedFiles(work);
      if (!conflicts.length) { await cleanupWork(p); throw fail(`The merge failed before it could start (${(m.stderr.trim() || m.stdout.trim()).split('\n')[0]}). Your local branch and the live plugin are unchanged; the trial merge was cleaned up.`); }
      p.pending = { worktree: work, branch: UPDATE_BRANCH, conflicts, target: p.update.target, startedAt: Date.now() };
      log(`CONFLICT in ${conflicts.length} file(s): ${conflicts.join(', ')}`);
      return { status: 'conflict', conflicts };
    }
    try {
      inspectPackage(work, { expectName: p.name });
    } catch (err) {
      if (err.code === 'PACKAGE_RENAMED' || err.code === 'INCOMPATIBLE_MANIFEST') { await cleanupWork(p); throw err; } // local untouched
      throw err;
    }
    await verifyBuild(p, work, log, { allowScripts });
    await fastForward(p, log);
    return { status: 'merged', head: await revParse(dir, 'local') };
  }

  /** For plugins that build from source, the merged tree must build before `local` moves. */
  async function verifyBuild(p, work, log, { allowScripts = false, keepOnTrust = false } = {}) {
    if (p.kind !== 'profile' || p.source.type !== 'git') return;
    const pkg = readJson(join(work, 'package.json'));
    if (!pkg.scripts?.build) return;
    log('verifying the merged tree builds…');
    try {
      await prepareSnapshot(p, work, log, { allowScripts });
    } catch (err) {
      if (err.needsTrust) {
        if (!keepOnTrust) await cleanupWork(p);
        throw err;
      }
      await cleanupWork(p);
      throw fail(`merged update does not build — local unchanged: ${err.message}`);
    } finally {
      rmSync(join(work, 'node_modules'), { recursive: true, force: true });
    }
  }

  async function fastForward(p, log) {
    const dir = env.repoDir(p.name);
    await returnToLocal(p.name, log); // the merge below moves whatever is checked out
    // unrelated uncommitted edits stay as they are; git refuses, changing nothing, if the update would overwrite one
    const ff = await git(dir, ['merge', '--ff-only', '-q', UPDATE_BRANCH], { allowFail: true });
    if (ff.code !== 0 && await isAncestor(dir, 'local', UPDATE_BRANCH)) {
      // committing now would move `local` away from the prepared update, so set the edits aside instead
      await requireClean(p.name, `The update would overwrite them. Set them aside (git stash push -u), ${p.pending ? 'finish' : 'update'} again, then bring them back (git stash pop).`);
    }
    if (ff.code !== 0) throw fail('Your local branch changed while the update was being prepared, so it was not applied. Nothing was lost: abort the update and run it again.');
    await cleanupWork(p);
    p.pending = null;
    p.update = { ...p.update, available: false };
    log(`local -> ${(await revParse(dir, 'local')).slice(0, 12)} (click Apply to deploy)`);
  }

  async function finishUpdate(p, log, { allowScripts = false, alwaysAllow = false } = {}) {
    if (alwaysAllow) await grantTrust(p);
    allowScripts = allowScripts || await trustHolds(p, log);
    if (!p.pending) throw fail(`There is no pending update for ${p.name}, so there is nothing to finish. Nothing was changed.`);
    const work = p.pending.worktree;
    const markers = await filesWithMarkers(work);
    if (markers.length) throw fail(`conflict markers remain in: ${markers.join(', ')}. Edit those files, remove the <<<<<<< / ======= / >>>>>>> lines, then mark them resolved (git add) and finish again.`);
    // only the user or their agent marks a file resolved: deleted and binary conflicts have no markers
    const left = await conflictedFiles(work);
    if (left.length) throw fail(`not marked resolved: ${left.join(', ')}. In the update worktree, run git add <file> to keep a file or git rm <file> to delete it, then finish again; your local branch is unchanged.`);
    inspectPackage(work, { expectName: p.name }); // a refusal keeps the worktree, and the resolution in it
    await git(work, ['add', '-A', '.']);
    if (await revParse(work, 'MERGE_HEAD')) await git(work, ['commit', '-q', '--no-edit']);
    // `git merge --abort` or `git reset` in the worktree leaves nothing to finish
    if (!(await isAncestor(work, 'upstream', 'HEAD'))) throw fail('the update was not merged: the merge in the update worktree was aborted or reset. Press Abort, then Update again; your local branch is unchanged.');
    await verifyBuild(p, work, log, { allowScripts, keepOnTrust: true });
    await fastForward(p, log);
    return { status: 'merged' };
  }

  async function abortUpdate(p, log) {
    if (p.pending) await git(p.pending.worktree, ['merge', '--abort'], { allowFail: true });
    await cleanupWork(p);
    p.pending = null;
    p.update = { ...(p.update ?? {}), available: true };
    log('update aborted; local unchanged');
    return { status: 'aborted' };
  }

  // ---------- apply / restore ----------

  const keepSnapshots = (reg) => Math.max(1, Number(process.env.LPM_KEEP_SNAPSHOTS) || Number(reg.settings?.keepSnapshots) || DEFAULT_KEEP_SNAPSHOTS);

  async function applyPlugin(p, reg, { ref, allowScripts = false, alwaysAllow = false, captureFeatures = false, restoring = false } = {}, log, after = []) {
    if (!restoring) assertAllowed(p, 'apply'); // Reapply all also restores a plugin with an unfinished update
    if (!ref) await requireClean(p.name); // an exact commit leaves the working tree alone
    if (p.disabled && !ref && (await localHead(env, p.name)) === p.lastCrash?.localHead && !(await isDirty(env, p.name))) {
      throw Object.assign(fail(`${p.name} crashed dsh and has not been changed since. Use "Work on it" to fix it, commit the fix, then Apply.`, 409), { code: 'INVALID_STATE_DISABLED' });
    }
    if (alwaysAllow) await grantTrust(p);
    allowScripts = allowScripts || await trustHolds(p, log);
    if (ref) log(`deploying ${ref}`);
    // idempotent: applying what is already live and linked changes nothing (no rebuild, no restart)
    const wanted = await revParse(env.repoDir(p.name), ref ?? 'local');
    let captures = [];
    if (captureFeatures && ref === undefined && wanted) {
      try {
        captures = await stageFeatureCapture({ repo: env.repoDir(p.name), plugin: p.name, commit: wanted, readSession, log });
      } catch (err) {
        log(`warning: feature capture could not be prepared: ${redact(err.message)}; deployment continues`);
      }
    }
    const publishCapture = () => {
      if (!captures.length) return;
      try {
        for (const capture of captures) {
          const feature = publishFeatureCapture(env.repoDir(p.name), p.name, capture);
          if (feature) log(`feature captured: ${feature.id}`);
        }
      } catch (err) {
        for (const capture of captures) discardFeatureCapture(capture);
        log(`warning: feature capture could not be saved: ${redact(err.message)}; deployment continues`);
      } finally {
        captures = [];
      }
    };
    if (wanted && p.applied && !p.linkLost && p.deployedSha === wanted && (p.kind === 'core' ? coreLinked(env, p) : profileLinked(env, p) && installLinked(env, p))) {
      const live = currentSnapshot(env, p.name);
      if (live && snapshotSha(live) === wanted) {
        publishCapture();
        log(`${p.name} is already running ${wanted.slice(0, 12)}; nothing to do`);
        return { deployedSha: wanted, noop: true };
      }
    }
    const txn = beginTxn(env, 'apply', p.name, { kind: p.kind, previousStable: currentSnapshot(env, p.name), core: p.kind === 'core' ? { path: p.core.path, backup: p.core.backup ?? null } : null });
    try {
      const history = Array.isArray(p.deployHistory) ? p.deployHistory : [];
      const sha = await deployCommit(env, p, wanted, log, { allowScripts, txn, keep: keepSnapshots(reg) });
      if (p.kind === 'core') {
        if (!coreLinked(env, p)) preserveNested(env, p, log);
        await applyCoreDepOverrides(env, p, log);
        phase(env, txn, 'linking');
        linkCore(env, p, log, { env, txn });
        p.core.dshVersion = env.dsh?.version ?? p.core.dshVersion;
        reg.dshVersion = env.dsh?.version ?? reg.dshVersion;
      } else {
        phase(env, txn, 'linking');
        await linkProfile(env, p, log);
      }
      phase(env, txn, 'linked');
      p.applied = true;
      p.linkLost = false;
      p.disabled = false;
      delete p.needsReset;
      if (!restoring) { delete p.reapply; delete p.ownRelease; } // your Apply is what ends a Reapply
      if (p.kind !== 'core') p.profile = env.profile;
      p.deployedSha = sha;
      p.deployHistory = [sha, ...history.filter((x) => x !== sha)].slice(0, HISTORY_MAX);
      reg.restartNeeded = true;
      startProbation(p, sha, p.kind === 'core' ? {} : { profile: env.profile });
      publishCapture();
      after.push(() => endTxn(env, txn));
      return { deployedSha: sha, snapshot: `${safeName(p.name)}@${sha.slice(0, 12)}` };
    } catch (err) {
      for (const capture of captures) discardFeatureCapture(capture);
      if (!isCrash(err)) {
        try {
          const live = recordLive(env, reg, p);
          if (live) {
            p.disabled = false;
            startProbation(p, live);
            log(`dsh will load ${live.slice(0, 12)} although Apply failed; the card shows this`);
          }
          endTxn(env, txn);
        } catch (recordErr) {
          // keep the journal entry: startup recovery finishes the job
          log(`warning: could not check what dsh uses now: ${redact(recordErr.message)}`);
        }
      }
      throw err;
    }
  }

  async function restorePlugin(p, reg, log, after = [], { stock = false } = {}) {
    // idempotent: if the original is already in place there is nothing to restore.
    // An unfinished crash revert may have taken the plugin out without restoring the original.
    if (!p.revert && !p.applied && (p.kind === 'core' ? !coreLinked(env, p) : !profileLinked(env, p))) {
      log(`${p.name} is already the original; nothing to do`);
      delete p.needsReset;
      return { noop: true };
    }
    if (!p.revert) assertAllowed(p, 'restore');
    const txn = beginTxn(env, 'restore', p.name, { kind: p.kind, core: p.kind === 'core' ? { path: p.core.path, backup: p.core.backup ?? null } : null });
    try {
      phase(env, txn, 'restoring');
      if (p.kind === 'core') await (stock ? stockCore : unlinkCore)(env, p, log);
      else await unlinkProfile(env, p, log, { stock });
      phase(env, txn, 'restored');
      delete p.revert;
      delete p.needsReset;
      p.applied = false;
      p.linkLost = false;
      reg.restartNeeded = true;
      log(`original restored; local repo is still tracked (${p.pending ? 'the unfinished update is kept: finish or abort it, then Apply' : 'Apply'} to switch back)`);
      after.push(() => endTxn(env, txn));
      return {};
    } catch (err) {
      if (!isCrash(err)) endTxn(env, txn);
      throw err;
    }
  }

  async function commit(p, { message } = {}, log) {
    assertAllowed(p, 'commit');
    await returnToLocal(p.name, log);
    const sha = await commitAll(env.repoDir(p.name), message?.trim() || `local edits ${new Date().toISOString()}`);
    log(sha ? `committed ${sha.slice(0, 12)}` : 'nothing to commit');
    return { sha };
  }

  /** Change a dependency range in the plugin's package.json as a commit on `local`. */
  async function setDepOverride(p, { dep, range }, log) {
    assertAllowed(p, 'setDep');
    const dir = env.repoDir(p.name);
    if (!dep) throw fail('Enter the dependency to override (for example @scope/package). Nothing was changed.');
    assertPackageName(dep);
    if (range) assertSpec(range);
    await requireClean(p.name);
    const file = join(dir, 'package.json');
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    pkg.dependencies = pkg.dependencies ?? {};
    if (range) {
      pkg.dependencies[dep] = range;
      p.depOverrides = { ...p.depOverrides, [dep]: range };
    } else {
      const orig = await git(dir, ['show', 'upstream:package.json'], { allowFail: true });
      const was = orig.code === 0 ? JSON.parse(orig.stdout).dependencies?.[dep] : undefined;
      if (was) pkg.dependencies[dep] = was; else delete pkg.dependencies[dep];
      const { [dep]: _, ...rest } = p.depOverrides ?? {};
      p.depOverrides = rest;
    }
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
    const sha = await commitAll(dir, range ? `dependency override ${dep} -> ${range}` : `remove dependency override ${dep}`, { paths: ['package.json'] });
    if (sha) delete p.overrideCheck; // it verified the overrides before this change
    log(`${sha ? `committed ${sha.slice(0, 12)}` : 'package.json unchanged'} — click Apply to activate`);
    return { sha };
  }

  /**
   * Check that every saved override is really in effect: it is in the
   * committed package.json that is deployed, and the dependency is installed.
   */
  async function verifyOverrides(p, sha, log) {
    const dir = env.repoDir(p.name);
    const head = await revParse(dir, 'local');
    const live = currentSnapshot(env, p.name);
    const results = [];
    for (const [dep, range] of Object.entries(p.depOverrides ?? {})) {
      const r = { dep, range, ok: false, installed: null, problem: null };
      try {
        const committed = JSON.parse((await git(dir, ['show', `local:package.json`])).stdout).dependencies?.[dep];
        if (committed !== range) throw new Error(`package.json has ${committed ?? 'nothing'}, expected ${range}`);
        const base = p.kind === 'core' ? p.core.nodeModules : (live ? join(live, 'node_modules') : null);
        if (!base) throw new Error('no live deployment found');
        if (p.kind !== 'core') {
          const deployed = readJson(join(live, 'package.json')).dependencies?.[dep];
          if (deployed !== range) throw new Error(`the live deployment has ${deployed ?? 'nothing'}, expected ${range}`);
        }
        r.installed = readJson(join(base, dep, 'package.json')).version;
        if (/^\d+\.\d+\.\d+/.test(range) && r.installed !== range) throw new Error(`installed ${r.installed}, expected ${range}`);
        r.ok = true;
      } catch (err) { r.problem = err.message; }
      results.push(r);
    }
    const ok = results.every((r) => r.ok) && (!head || head.startsWith(sha) || sha.startsWith(head));
    const check = { ok, sha, at: new Date().toISOString(), results };
    p.overrideCheck = check;
    for (const r of results) log(`${r.ok ? 'verified' : 'NOT verified'} ${r.dep} -> ${r.range}${r.installed ? ` (installed ${r.installed})` : ''}${r.problem ? `: ${r.problem}` : ''}`);
    if (!ok) throw fail(`Override verification failed: ${results.filter((r) => !r.ok).map((r) => `${r.dep}: ${r.problem}`).join('; ') || 'the deployed commit is not the latest saved one'}`);
    log(`verified: the latest saved overrides are applied (${sha.slice(0, 12)})`);
    return check;
  }

  /** Save the override typed in the form (if any), apply it, then verify it end to end. */
  async function applyOverrides(p, reg, { dep, range, allowScripts, alwaysAllow }, log, after = []) {
    if (dep) await setDepOverride(p, { dep, range: range || 'latest' }, log);
    else if (!Object.keys(p.depOverrides ?? {}).length) throw fail('There is no override to apply. Enter a dependency and Save or Apply it.');
    const res = await applyPlugin(p, reg, { allowScripts, alwaysAllow }, log, after);
    const check = await verifyOverrides(p, res.deployedSha, log);
    return { ...res, verified: check.ok };
  }

  /**
   * Switch every Link lost plugin back to its Running version (ADR 0002): no
   * origin is checked, nothing is updated or committed. A built-in plugin whose
   * Running version was applied on another dsh version stays stock (interim rule,
   * ADR 0003). Fails when any plugin could not be switched back on.
   */
  async function reapplyAll(log, { only } = {}) {
    const reg = load();
    const started = structuredClone(reg);
    const summary = [];
    const notes = [];
    const after = [];
    let failed = 0;
    const linked = (p) => (p.kind === 'core' ? coreLinked(env, p) : profileLinked(env, p) && installLinked(env, p));
    for (const p of Object.values(reg.plugins)) {
      if (!p.applied) { summary.push(`${p.name}: not applied, left as it is`); continue; }
      if (only && !only.includes(p.name)) continue;
      try {
        if (linked(p)) {
          p.linkLost = false;
          summary.push(`${p.name}: ok`);
        } else {
          p.linkLost = true;
          const madeFor = p.kind === 'core' ? p.core.dshVersion ?? reg.dshVersion : null;
          // a release of this plugin you installed yourself (`dsh plugin add`) must not be undone
          let other = null;
          if (p.name === SELF) try { other = readJson(join(env.profileDir, 'node_modules', SELF, 'package.json')).version; } catch { /* not installed */ }
          if (other && (other !== p.upstreamVersion || other === p.ownRelease)) {
            const note = `${p.name}: left as ${other}, which you installed yourself. Apply your version to switch back.`;
            notes.push(note);
            summary.push(note);
          } else if (madeFor && env.dsh?.version && madeFor !== env.dsh.version) {
            p.core.dshVersion = madeFor;
            const note = `${p.name}: left stock because dsh changed ${madeFor} → ${env.dsh.version}. Apply it yourself to use your version on this dsh, or Unlink it.`;
            notes.push(note);
            summary.push(note);
          } else {
            if (!p.deployedSha || !(await revParse(env.repoDir(p.name), p.deployedSha))) throw fail('its Running version is not in its repo any more. Apply the commit you want.');
            await applyPlugin(p, reg, { ref: p.deployedSha, restoring: true }, log, after);
            summary.push(`${p.name}: re-applied`);
          }
        }
        p.lastError = null;
      } catch (err) {
        failed++;
        p.lastError = err.message;
        summary.push(`${p.name}: ERROR ${err.message}`);
        log(`${p.name}: ${err.message}`);
      }
    }
    if (failed) {
      if (reg.upgrade) reg.upgrade = { ...reg.upgrade, lost: failed }; // the banner stays
    } else if (!only) {
      reg.upgrade = null;
      if (env.dsh) reg.dshVersion = env.dsh.version;
    }
    // Merge only fields changed by this pass into the latest registry. Concurrent
    // settings, notices, entries and untouched plugin fields must survive.
    const fresh = load();
    for (const [name, before] of Object.entries(started.plugins)) {
      const changed = reg.plugins[name];
      const current = fresh.plugins[name];
      if (!changed || !current) continue;
      for (const field of new Set([...Object.keys(before), ...Object.keys(changed)])) {
        if (JSON.stringify(before[field]) === JSON.stringify(changed[field])) continue;
        if (Object.hasOwn(changed, field)) current[field] = structuredClone(changed[field]);
        else delete current[field];
      }
    }
    for (const field of ['upgrade', 'dshVersion', 'restartNeeded']) {
      if (JSON.stringify(started[field]) === JSON.stringify(reg[field])) continue;
      if (Object.hasOwn(reg, field)) fresh[field] = structuredClone(reg[field]);
      else delete fresh[field];
    }
    save(fresh);
    for (const fnAfter of after) fnAfter();
    for (const s of summary) log(s);
    if (failed) {
      throw fail(`${failed} plugin(s) could not be switched back on and are still Link lost.\n${summary.join('\n')}`);
    }
    return { summary, notes };
  }

  // ---------- reset to stock ----------

  /** How to put Local Plugins back by hand once it has been taken out of dsh. */
  const retrySelf = () => `Your repos, with all their commits, are in ${env.root}. To retry: dsh plugin --profile ${env.profile} add ${SELF}, then start dsh.`;

  /** Would the Local Plugins now in the profile start? If not, dsh goes on without it. */
  async function dropBrokenSelf(log) {
    if (profileSpec(env, SELF) === null) return null;
    try {
      await checkSelfRuns(join(env.profileDir, 'node_modules', SELF), log);
      return null;
    } catch (err) {
      const reason = redact(err.message);
      log(`the stock ${SELF} cannot load: ${reason}`);
      await removeFromProfile(env, { name: SELF }, log);
      return reason;
    }
  }

  /**
   * Every plugin of yours back to its Stock latest release (ADR 0003): third-party plugins
   * from their origin, built-in ones as the installed dsh ships them. Repos, commits and
   * Running versions are kept. Local Plugins goes last. `terminal` is the command run while
   * dsh cannot start, where dsh comes before this plugin.
   */
  async function reset(log, { terminal = false } = {}) {
    const reg = load();
    const from = reg.upgrade?.from ?? reg.dshVersion;
    const to = env.dsh?.version ?? reg.dshVersion;
    // Local Plugins linked to its stable path but never applied (a developer install) has nothing of yours
    const upgraded = Boolean(from && to && from !== to);
    for (const p of Object.values(reg.plugins)) {
      // the versions stay with the mark, for a plugin that is only returned at a later start
      if ((p.applied || p.revert || (p.name !== SELF && dshUses(env, p))) && (upgraded || !p.needsReset)) p.needsReset = upgraded ? { from, to } : true;
      // already stock but not yet applied again: Reapply for the new dsh
      else if (upgraded && p.reapply) p.reapply = { from, to, sha: p.reapply.sha, base: p.reapply.base, status: 'pending', auto: p.name === SELF };
    }
    // recorded first: a start that dies here goes on with the plugins still marked, and no others
    reg.dshVersion = to;
    reg.upgrade = null;
    save(reg);

    // a plugin of another profile stays marked until that profile starts; 0.3.x recorded none,
    // so one that no other profile runs is dealt with here
    const orphan = (p) => p.kind !== 'core' && !p.profile && !runningElsewhere(p).length;
    const here = (p) => p.kind === 'core' || p.profile === env.profile || p.revert || dshUses(env, p) || orphan(p);
    const names = Object.values(reg.plugins).filter((p) => p.needsReset && here(p)).map((p) => p.name).sort((a, b) => (a === SELF) - (b === SELF) || a.localeCompare(b));
    const done = [];
    const failed = [];
    for (const name of names) {
      try {
        await withPlugin(name, async (p, r, after) => {
          if (p.revert || dshUses(env, p)) p.applied = true; // the record may be behind what dsh loads
          const mark = p.needsReset;
          // nothing to unlink: what you removed from the profile is not installed again
          if (orphan(p) && !p.revert && !dshUses(env, p) && profileSpec(env, name) === null) {
            Object.assign(p, { applied: false, linkLost: false });
            delete p.needsReset;
          } else {
            await restorePlugin(p, r, log, after, { stock: true });
          }
          if (dshUses(env, p)) throw fail('dsh still uses your version');
          if (await hasChanges(name)) p.reapply = { from: mark?.from ?? null, to: mark?.to ?? to, sha: p.deployedSha ?? null, status: 'pending', auto: name === SELF && Boolean(mark?.from) };
        });
        done.push(name);
      } catch (err) {
        if (isCrash(err)) throw err;
        failed.push({ name, error: redact(err.message) });
        log(`${name}: could not be returned to stock: ${redact(err.message)}`);
      }
    }

    let selfRemoved = null;
    if (terminal && failed.some((f) => f.name === SELF)) {
      selfRemoved = failed.find((f) => f.name === SELF).error;
      await removeFromProfile(env, { name: SELF }, log);
    } else if (terminal || done.includes(SELF)) {
      selfRemoved = await dropBrokenSelf(log);
    }

    const fresh = load();
    if (selfRemoved && fresh.plugins[SELF]) Object.assign(fresh.plugins[SELF], { applied: false, linkLost: false, needsReset: undefined });
    const changed = from && to && from !== to ? `dsh changed ${from} → ${to}: ` : '';
    if (done.length) addNotice(fresh, { kind: 'info', plugin: null, title: `${changed}${done.length} plugin(s) are back to stock`, message: `${done.join(', ')}. Your repos and commits are kept; Apply switches your version back on.` });
    if (selfRemoved) addNotice(fresh, { kind: 'info', plugin: SELF, title: `${SELF} was taken out of dsh`, message: `${selfRemoved} ${retrySelf()}` });
    if (done.length || selfRemoved) fresh.restartNeeded = true;
    save(fresh);
    return { reset: done, failed, selfRemoved, retry: selfRemoved ? retrySelf() : null };
  }

  // ---------- Reapply ----------

  async function hasChanges(name) {
    const dir = env.repoDir(name);
    return (await uncommittedFiles(dir)).length > 0 || (await git(dir, ['rev-list', '--count', 'upstream..local'])).stdout.trim() !== '0';
  }

  function toReapply(reg, name) {
    const p = getPlugin(reg, name);
    if (!p.reapply) throw fail(`There is nothing to Reapply for ${name}. Nothing was changed.`, 409);
    return p;
  }

  /** Before the agent starts: hand edits are committed so it sees them, and `upstream` is the latest release. */
  async function prepareReapply(p, log) {
    await returnToLocal(p.name, log);
    await setAsideUnfinished(p, log);
    const sha = await commitAll(env.repoDir(p.name), 'uncommitted edits, saved for Reapply');
    if (sha) log(`committed your uncommitted edits (${sha.slice(0, 12)})`);
    const result = await prepareFeatures(p, log);
    // `base` is what the agent starts from: while `local` is still there, dirt in the tree is its unfinished work
    p.reapply = { ...p.reapply, base: await revParse(env.repoDir(p.name), 'local'), status: 'starting', at: Date.now(), preparedAt: Date.now(), sessionId: undefined, error: undefined };
    return result;
  }

  /** An agent that stopped half way leaves a stock tree with your changes removed: keep it in a stash, never commit it. */
  async function setAsideUnfinished(p, log) {
    const dir = env.repoDir(p.name);
    const merging = Boolean(await revParse(dir, 'MERGE_HEAD'));
    if (!merging && p.reapply.base !== await revParse(dir, 'HEAD')) return;
    const files = await uncommittedFiles(dir);
    if (merging) await git(dir, ['merge', '--quit']);
    if (!files.length) return;
    await git(dir, ['stash', 'push', '-q', '--include-untracked', '-m', 'left by an unfinished Reapply']);
    log(`set aside what an unfinished Reapply left in ${dir} (git stash list shows it); your commits are unchanged`);
  }

  function reapplyDraft({ name }) {
    const p = toReapply(load(), name);
    const repo = env.repoDir(p.name);
    const commits = execFileSync('git', ['-C', repo, 'log', '--reverse', '--abbrev=12', '--format=%h %s', 'upstream..local'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).split('\n').filter(Boolean);
    return createReapplyDraft({ env, plugin: p, commits, features: listFeatures(repo, p.name).reverse() });
  }

  function setReapply(name, fields) {
    const reg = load();
    const p = toReapply(reg, name);
    p.reapply = { ...p.reapply, ...fields };
    save(reg);
  }

  /** One page gets to start the automatic Reapply; a claim left behind by a closed page expires. */
  function claimReapply({ name }) {
    const reg = load();
    const r = reg.plugins[name]?.reapply;
    if (reg.restartNeeded) return { claimed: false }; // the restart would kill the agent: start after it
    if (!r?.auto || !(r.status === 'pending' || (r.status === 'starting' && Date.now() - r.at > CLAIM_MS))) return { claimed: false };
    setReapply(name, { status: 'starting', at: Date.now(), preparedAt: undefined });
    return { claimed: true };
  }

  function reapplyStarted({ name, sessionId }) {
    if (typeof sessionId !== 'string' || !sessionId) throw fail('sessionId must be a non-empty session identifier');
    setReapply(name, { status: 'running', sessionId, pid: process.pid, at: Date.now(), preparedAt: undefined, error: undefined });
    return {};
  }

  function reapplyFailed({ name, error }) {
    const r = load().plugins[name]?.reapply;
    if (r?.status === 'running') return {}; // another page started that one
    // prepared but no agent opened: nobody has touched the tree, so later edits are yours
    const unused = r?.status === 'starting' && r.preparedAt ? { base: undefined } : {};
    setReapply(name, { ...unused, preparedAt: undefined, status: 'failed', sessionId: undefined, at: Date.now(), error: redact(String(error ?? 'the agent could not be started')).slice(0, 300) });
    return {};
  }

  /** How did each Reapply agent end? One with no finished turn is still running, unless its dsh is gone. */
  async function checkReapplySessions() {
    const watched = Object.values(load().plugins).filter((p) => p.reapply?.sessionId && p.reapply.status !== 'done');
    for (const { name, reapply: { sessionId, pid } } of watched) {
      let reason;
      try { reason = (await readSession?.(sessionId))?.events?.findLast((e) => e.type === 'turn/end')?.data?.reason; } catch { /* unreadable: judge by its dsh */ }
      const now = load().plugins[name]?.reapply;
      if (now?.sessionId !== sessionId) continue;
      let status, error;
      if (reason?.kind === 'completed') status = 'done';
      else if (reason?.kind) [status, error] = ['failed', String(reason.error?.message ?? (reason.kind === 'error' ? 'the model request failed' : 'the agent stopped before it finished'))];
      else if (now.status === 'running' && pid && processGone(pid)) [status, error] = ['failed', 'dsh was restarted before the agent finished'];
      if (!status || now.status === status) continue;
      setReapply(name, { status, error: error && redact(error).slice(0, 300) });
    }
  }

  /** The plugin an agent is working on right now, if any: a restart would cut it off. */
  async function reapplyRunning() {
    await checkReapplySessions();
    return Object.values(load().plugins).find((p) => reapplyBusy(p.reapply))?.name ?? null;
  }

  // ---------- remove / disk / cleanup ----------

  /**
   * "Delete local plugin": stop tracking it. Nothing is destroyed: the repo (with every commit and
   * stash) moves to .trash/<name>-<time>/ and can be moved back. Refused while the plugin is applied
   * or dsh still uses it ("Unlink" first), while an update is unfinished, or without the plugin's name
   * typed back.
   */
  async function deletePlugin({ name, confirmName }, log) {
    const reg = load();
    const p = getPlugin(reg, name);
    if (confirmName !== name) throw Object.assign(fail(`type the plugin name (${name}) to confirm`, 400), { code: 'CONFIRMATION_MISMATCH' });
    if (name === SELF) return deleteSelf(log);
    // the record may be behind (e.g. rebuilt): correct it, so the card offers Unlink
    const used = dshUses(env, p);
    if (used && !p.applied) {
      recordLive(env, reg, p);
      p.applied = true;
      save(reg);
    }
    if (p.applied) throw Object.assign(fail(`${name} is still applied. Unlink it first (Unlink restores the original), then delete.`, 409), { code: 'NOT_UNLINKED' });
    assertAllowed(p, 'delete');
    const profiles = runningElsewhere(p);
    if (profiles.length) throw fail(`Other dsh profiles still run your version of ${name} (profile ${profiles.join(', ')}). Open Local Plugins there and unlink it (if no Unlink is offered, press Delete there first), then delete again. Nothing was changed.`, 409);
    const trash = join(env.trashDir, `${safeName(name)}-${stamp()}`);
    await trashRepo(p, trash, { title: `${name} was removed from the list`, message: `Your repo, with all its commits, is in ${trash}. Move that folder back to ${env.repoDir(name)} and run "Repair installation" to track it again.` }, log);
    return { trash };
  }

  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

  /** Stop tracking a plugin that is not in dsh: its repo moves to `trash`, nothing is erased. */
  async function trashRepo(p, trash, notice, log) {
    const { name } = p;
    const txn = beginTxn(env, 'delete', name, { trash });
    try {
      mkdirSync(dirname(trash), { recursive: true, mode: 0o700 });
      phase(env, txn, 'snapshots');
      await removeAllSnapshots(env, p);
      cleanupWorkQuiet(p);
      phase(env, txn, 'moving');
      renameSync(env.repoDir(name), trash);
      phase(env, txn, 'moved');
      const fresh = load();
      delete fresh.plugins[name];
      if (notice) addNotice(fresh, { kind: 'info', plugin: null, ...notice });
      save(fresh);
      endTxn(env, txn);
      log(`moved ${env.repoDir(name)} -> ${trash}`);
    } catch (err) {
      if (!isCrash(err)) endTxn(env, txn);
      throw err;
    }
  }

  /**
   * Delete Local Plugins entirely. Every other plugin goes back to stock first, then this
   * one leaves dsh, and only then do the repos move to the trash: until that last step a
   * failure leaves a working manager that still has all of them.
   */
  /** This dsh home's other profiles, each seen as dsh would boot it. */
  function otherProfiles() {
    let names = [];
    try { names = readdirSync(join(env.dshHome, 'profiles'), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* none */ }
    return names.filter((n) => n !== env.profile && existsSync(join(env.dshHome, 'profiles', n, 'package.json')))
      .map((profile) => createEnv({ dshHome: env.dshHome, profile, dsh: env.dsh }));
  }

  /** The other profiles dsh would load your version of a third-party plugin in. */
  const runningElsewhere = (p) => (p.kind === 'core' ? [] : otherProfiles().filter((other) => dshUses(other, p)).map((other) => other.profile));

  /** Unlink from a profile that does not run it would install it here and record it as unlinked. */
  function assertRunsHere(p) {
    if (p.revert || dshUses(env, p)) return;
    const profiles = runningElsewhere(p);
    if (profiles.length) throw fail(`${p.name} does not run your version in this profile, but in profile ${profiles.join(', ')}. Open Local Plugins there and unlink it. Nothing was changed.`, 409);
  }

  async function deleteSelf(log) {
    const reg = load();
    const self = reg.plugins[SELF];
    const others = Object.values(reg.plugins).filter((p) => p.name !== SELF);
    const unfinished = Object.values(reg.plugins).filter((p) => p.pending).map((p) => p.name);
    if (unfinished.length) throw fail(`Finish or abort the unfinished update of ${unfinished.join(', ')} first. Nothing was changed.`, 409);
    const set = Object.keys(reg.quarantine ?? {});
    if (set.length) throw fail(`The registry entry of ${set.join(', ')} is damaged, so it cannot be returned to stock. Run "Repair installation" first. Nothing was changed.`, 409);

    // another profile that runs a tracked version would be left with a dangling link: refuse first
    const elsewhere = otherProfiles().flatMap((other) => Object.values(reg.plugins)
      .filter((p) => p.kind !== 'core' && dshUses(other, p)).map((p) => `${p.name} (profile ${other.profile})`));
    if (elsewhere.length) throw fail(`Other dsh profiles still run your version of ${elsewhere.join(', ')}. Open Local Plugins in that profile and unlink it there (for ${SELF}, remove it with "dsh plugin remove"), then delete again. Nothing was changed.`, 409);

    for (const { name, kind, profile } of others) {
      // applied in another profile that no longer uses it: restoring here would install it into this one
      if (kind !== 'core' && profile && profile !== env.profile && !dshUses(env, reg.plugins[name])) continue;
      try {
        await withPlugin(name, async (p, r, after) => {
          if (p.revert || dshUses(env, p)) p.applied = true; // the record may be behind what dsh loads
          await restorePlugin(p, r, log, after);
          if (dshUses(env, p)) throw fail('dsh still uses your version');
        });
      } catch (err) {
        if (isCrash(err)) throw err;
        throw fail(`${name} could not be returned to stock: ${err.message}. Nothing was moved to the trash; fix this and delete again.`, 409);
      }
    }
    await removeFromProfile(env, self, log);

    const trash = join(env.trashDir, `${SELF}-${stamp()}`);
    for (const p of others) await trashRepo(p, join(trash, safeName(p.name)), null, log);
    // conflict resolutions of an update no longer tracked live here
    if (existsSync(env.workDir)) { mkdirSync(trash, { recursive: true, mode: 0o700 }); renameSync(env.workDir, join(trash, '.work')); }
    await trashRepo(self, join(trash, SELF), { title: `${SELF} was deleted`, message: `Every plugin is back to stock. Your repos, with all their commits, are in ${trash}. Restart dsh web to finish.` }, log);
    const fresh = load();
    fresh.restartNeeded = true;
    save(fresh);
    return { trash };
  }

  function cleanupWorkQuiet(p) {
    try { rmSync(join(env.workDir, safeName(p.name)), { recursive: true, force: true }); } catch { /* none */ }
  }

  async function sizeOf(path) {
    if (!existsSync(path)) return 0;
    const r = await run('du', ['-sk', path], { allowFail: true, timeoutMs: 60_000 });
    const kb = Number(String(r.stdout).split('\t')[0]);
    return Number.isFinite(kb) ? kb * 1024 : 0;
  }

  /** Disk used by repos, deployments, worktrees, backups and the trash (symlinks are not followed). */
  async function diskUsage() {
    const reg = load();
    const plugins = {};
    let total = 0;
    const listDir = (d) => { try { return readdirSync(d); } catch { return []; } };
    for (const p of Object.values(reg.plugins)) {
      const safe = safeName(p.name);
      const snaps = await Promise.all(listDir(env.deployedDir).filter((n) => n.startsWith(`${safe}@`)).map((n) => sizeOf(join(env.deployedDir, n))));
      const backups = await Promise.all(listDir(env.backupDir).filter((n) => n.startsWith(`${safe}@`)).map((n) => sizeOf(join(env.backupDir, n))));
      const row = { repo: await sizeOf(env.repoDir(p.name)), snapshots: snaps.reduce((a, b) => a + b, 0), snapshotCount: snaps.length, worktrees: await sizeOf(join(env.workDir, safe)), backups: backups.reduce((a, b) => a + b, 0) };
      row.total = row.repo + row.snapshots + row.worktrees + row.backups;
      plugins[p.name] = row;
      total += row.total;
    }
    const trash = await sizeOf(env.trashDir);
    return { plugins, trash, total: total + trash, at: Date.now() };
  }

  /**
   * Remove deployment snapshots beyond the retention limit (never the running or the previous
   * version) and trial-merge folders that hold no work.
   * Without `execute` it only reports what it would remove and how much space that frees.
   */
  async function cleanup({ execute = false } = {}, log) {
    const reg = load();
    const plan = [];
    for (const p of Object.values(reg.plugins)) {
      for (const path of planPrune(env, p, { keep: keepSnapshots(reg) })) plan.push({ plugin: p.name, path, name: basename(path), bytes: await sizeOf(path) });
    }
    const orphans = [];
    for (const { name: n } of (await orphanWorktrees(env, reg)).filter((o) => !o.holdsWork)) orphans.push({ name: n, path: join(env.workDir, n), bytes: await sizeOf(join(env.workDir, n)), kind: 'worktree' });
    for (const s of plan) s.kind = 'snapshot';
    const bytes = plan.reduce((a, b) => a + b.bytes, 0) + orphans.reduce((a, b) => a + b.bytes, 0);
    if (execute) {
      for (const o of orphans) {
        const owner = Object.values(reg.plugins).find((p) => safeName(p.name) === o.name);
        if (owner) { await git(env.repoDir(owner.name), ['worktree', 'remove', '--force', o.path], { allowFail: true }); await git(env.repoDir(owner.name), ['worktree', 'prune'], { allowFail: true }); }
        rmSync(join(o.path, 'node_modules'), { recursive: true, force: true });
        rmSync(o.path, { recursive: true, force: true });
        log(`removed leftover trial merge ${o.name}`);
      }
      for (const p of Object.values(reg.plugins)) {
        await pruneSnapshots(env, p, log, { keep: keepSnapshots(reg) });
      }
      log(`removed ${plan.length} old snapshot(s) and ${orphans.length} leftover trial merge(s), freed ${(bytes / 1048576).toFixed(1)} MB`);
    }
    return { executed: Boolean(execute), snapshots: [...plan, ...orphans].map(({ path, ...rest }) => rest), bytes };
  }

  /** The only user-editable setting: how many deployments to keep per plugin. */
  function setSettings({ keepSnapshots: n } = {}) {
    const v = Number(n);
    if (!Number.isInteger(v) || v < 1 || v > 20) throw fail('Keep between 1 and 20 deployments per plugin. The setting was not changed.');
    const reg = load();
    reg.settings = { ...(reg.settings ?? {}), keepSnapshots: v };
    save(reg);
    return { keepSnapshots: v };
  }

  // ---------- startup recovery / repair ----------

  /**
   * An entry read back from its repo may be one dsh is running: record that, and what
   * Unlink needs to put a built-in package back.
   */
  function recogniseLive(reg, p) {
    if (!dshUses(env, p)) return false;
    if (p.kind === 'core') {
      Object.assign(p.core, findCoreBackup(env, p.name));
      const nested = join(env.root, '.nested', safeName(p.name));
      p.core.nested = existsSync(nested) ? nested : null;
    }
    p.applied = true;
    recordLive(env, reg, p);
    return true;
  }

  /**
   * Finish or roll back operations a dead process left behind, sweep leftovers, and make the
   * registry agree with the filesystem wherever that is safe. Idempotent: running it again
   * (the "Repair installation" button) on a healthy install changes nothing.
   */
  async function repair(log = () => {}) {
    secureDirs(env, log);
    let reg;
    try {
      reg = load();
    } catch (err) {
      if (!(err instanceof RegistryError) || !['REGISTRY_CORRUPT', 'REGISTRY_INVALID'].includes(err.code)) throw err;
      // never discard it: keep the broken file, then rebuild from the plugin repos (which are the real data)
      const { reg: rebuilt, kept, found } = await rebuildRegistry(env, log);
      reg = rebuilt;
      for (const name of found) recogniseLive(reg, reg.plugins[name]);
      addNotice(reg, { kind: 'registry-rebuilt', title: 'The registry was damaged and has been rebuilt', message: `${err.message.split('. ')[0]}. The broken file is kept as ${kept}. ${found.length} plugin(s) were found from their repos: ${found.join(', ') || 'none'}. Check each plugin's state; "Apply" re-links anything that is not active.` });
      save(reg);
    }
    // repos that are on disk but not listed (moved back from the trash, restored from a backup) are adopted, not applied
    for (const entry of orphanEntries(env, new Set(Object.keys(reg.plugins).concat(Object.keys(reg.quarantine ?? {}))), log)) {
      reg.plugins[entry.name] = entry;
      const state = recogniseLive(reg, entry) ? '(applied: dsh is using your version).' : '(not applied). Apply when you want dsh to use it.';
      addNotice(reg, { kind: 'info', title: `${entry.name} is tracked again`, message: `Found its repo in ${env.repoDir(entry.name)} and added it back ${state}` });
      log(`adopted ${entry.name} from its repo`);
    }
    const swept = await sweepStale(env, reg, { log });
    const { handled, kept } = await recoverInterrupted(env, reg, { log });
    const adopted = await adoptLegacySnapshots(env, reg, { log });
    const issues = await reconcile(env, reg, { fix: true, log });
    save(reg);
    const left = issues.filter((i) => !i.fixed && i.severity !== 'info');
    log(left.length ? `${left.length} problem(s) need your attention (see the plugin cards)` : 'installation is consistent');
    return { swept, recovered: handled, unresolved: kept, adopted, issues };
  }

  /**
   * Did a freshly applied deployment crash dsh, or was a revert left unfinished? Record it and
   * take that code out of dsh. Runs before anything that yields (see lib/health.js).
   */
  function takeOutCrashed(log) {
    let reg;
    try { reg = load(); } catch { return { crashed: [], watching: [] }; } // repair() rebuilds it
    const health = noteBoot(reg, { profile: env.profile, listed: (p) => p.kind === 'core' || profileSpec(env, p.name) !== null });
    save(reg);
    for (const name of health.crashed) {
      log(`${name}: dsh restarted within the health window after Apply — reverting`);
      try {
        takeOut(env, reg.plugins[name], log);
        save(reg);
      } catch (err) {
        log(`${name}: could not take it out of dsh yet: ${redact(err.message)}`); // the revert tries again
      }
    }
    return health;
  }

  /** The rest of the revert: rescue the work, bring back a release that works, tell the user. */
  async function finishReverts({ crashed, watching }, log) {
    const reg = load();
    const reverted = [];
    for (const name of crashed) {
      const p = reg.plugins[name];
      if (!p?.revert) continue;
      try {
        reverted.push({ plugin: name, ...(await revertCrashed(env, reg, p, { trustHolds, keep: keepSnapshots }, log)) });
      } catch (err) {
        if (isCrash(err)) throw err;
        delete p.revert;
        addNotice(reg, { kind: 'crash-revert-failed', plugin: name, title: `${name} may have crashed dsh, and reverting it failed`, message: `${err.message}. Run "Repair installation", or run this in a terminal: node "${undoScript(env)}" --home "${env.dshHome}" --profile ${env.profile} --all` });
        log(`${name}: revert failed: ${err.message}`);
      }
      save(reg);
    }
    return { crashed, reverted, watching };
  }

  /** The health timer fired for these plugins: their code survived. */
  function healthy(names) {
    const reg = load();
    if (markHealthy(reg, names)) save(reg);
  }

  /** Graceful shutdown or an explicit restart: not a crash. */
  function cleanExit() {
    try {
      const reg = load();
      markCleanExit(reg);
      save(reg);
    } catch { /* the process is going away anyway */ }
  }

  /** Local Plugins is one of the local plugins from the first start on, at the release you installed. */
  async function listSelf(log) {
    if (!selfDir || load().quarantine?.[SELF]) return;
    try {
      if (load().plugins[SELF]) return await withPlugin(SELF, (p) => followInstalledSelf(env, p, log));
      const entry = await createSelfEntry(env, selfDir, log);
      if (!entry) return;
      const reg = load();
      reg.plugins[SELF] = entry;
      save(reg);
    } catch (err) {
      log(`warning: ${SELF} could not be listed as a local plugin: ${redact(err.message)}`); // the next start tries again
    }
  }

  /**
   * Is a lost link only a reinstall's doing: dsh still asks for the plugin, and what is
   * installed is a release your Running version was made from? Anything else was your choice.
   */
  async function onlyReinstalled(p) {
    const core = p.kind === 'core';
    if (p.ownRelease && profileSpec(env, p.name) !== null && !profileLinked(env, p)) return false;
    if (!core && profileSpec(env, p.name) !== p.originalSpec && !profileLinked(env, p)) return false;
    let installed;
    try { installed = readJson(join(core ? p.core.path : join(env.profileDir, 'node_modules', p.name), 'package.json')).version; } catch { return true; } // nothing else is there
    // your exact pin counts too: the profile asks for it again however far Update has moved since
    const releases = [p.source.type === 'npm' ? p.upstreamVersion : null, p.originalSpec];
    for (const ref of [p.deployedSha, 'upstream']) {
      const r = await git(env.repoDir(p.name), ['show', `${ref}:package.json`], { allowFail: true });
      if (r.code === 0) releases.push(JSON.parse(r.stdout).version);
    }
    return releases.includes(installed);
  }

  /**
   * On a new dsh every plugin goes back to stock (ADR 0003); after a reinstall of the same
   * one, the Running versions are switched back on (ADR 0002). Neither starts an agent.
   */
  async function afterDshChange(booted, log) {
    const { upgrade } = booted;
    const upgraded = Boolean(upgrade?.from && upgrade.to && upgrade.from !== upgrade.to);
    if (upgraded || Object.values(booted.plugins).some((p) => p.needsReset)) { await reset(log); return; }
    // only what this profile loaded: another profile's dsh shares the home
    const lost = Object.values(booted.plugins).filter((p) => p.linkLost && (p.kind === 'core' || p.profile === env.profile)).map((p) => p.name);
    if (!upgrade || !lost.length) return;
    const back = [];
    for (const name of lost) if (await onlyReinstalled(booted.plugins[name])) back.push(name);
    try {
      if (back.length) {
        const { notes } = await reapplyAll(log, back.length === upgrade.lost ? {} : { only: back });
        const fresh = load();
        addNotice(fresh, { kind: 'info', plugin: null, title: 'dsh was reinstalled: your Running versions are switched back on', message: notes.length ? notes.join(' ') : `${back.join(', ')}. Restart dsh web to load them.` });
        save(fresh);
      }
      // the rest were not a reinstall: they are shown as Link lost, not offered to Reapply all
      if (back.length < lost.length) {
        const fresh = load();
        fresh.upgrade = null;
        save(fresh);
      }
    } catch (err) {
      if (isCrash(err)) throw err;
      log(`warning: ${redact(err.message)}`); // they stay Link lost, with Reapply all to try again
    }
  }

  /** Run once per process start, before anything else touches the install. */
  async function startup(log = () => {}) {
    // first, so the emergency command exists even if recovery fails
    try { installUndo(env); } catch (err) { log(`warning: the emergency undo script could not be installed: ${err.message}`); }
    const crash = takeOutCrashed(log);        // before the first await
    const result = await repair(log);
    await listSelf(log);
    const reg = boot();                       // sets restartNeeded=false: this process IS the restart
    const health = await finishReverts(crash, log); // may set it again if it had to revert something
    await afterDshChange(reg, log);
    return { ...result, health, upgrade: load().upgrade };
  }

  function dismissNotice({ id }) {
    const reg = load();
    const n = (reg.notices ?? []).find((x) => x.id === id);
    if (n) n.dismissed = true;
    save(reg);
    return { dismissed: Boolean(n) };
  }

  function dismissProblems({ ids }) {
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'string')) throw fail('ids must be a list of problem ids. Nothing was changed.');
    const reg = load();
    reg.dismissedProblems = [...new Set([...(reg.dismissedProblems ?? []), ...ids])];
    save(reg);
    return { dismissed: ids.length };
  }

  /** A dismissal ends with its problem. Loads and saves without yielding, so no other write is lost. */
  function forgetSolved(problems) {
    const reg = load();
    const had = reg.dismissedProblems ?? [];
    const kept = had.filter((id) => problems.some((x) => x.id === id));
    if (kept.length === had.length) return kept;
    reg.dismissedProblems = kept;
    save(reg);
    return kept;
  }

  // ---------- boot / read-only ----------

  /** Called once per process start. */
  function boot() {
    backupBeforeMigration(env.registryFile); // keeps registry.json.v<N>.bak once, before the first v2 save
    const reg = load();
    const now = env.dsh?.version ?? null;
    if (!reg.dshVersion) reg.dshVersion = now;
    let lost = 0;
    for (const p of Object.values(reg.plugins)) {
      if (!p.applied) { p.linkLost = false; continue; }
      p.linkLost = p.kind === 'core' ? !coreLinked(env, p) : !profileLinked(env, p);
      // registries from before this was recorded: whoever runs it is the profile that loads it
      if (p.kind !== 'core' && !p.linkLost) p.profile ??= env.profile;
      // registries from before this was recorded: the last (re)apply's dsh version
      if (p.kind === 'core') p.core.dshVersion ??= reg.dshVersion;
      if (p.linkLost) lost++;
    }
    if (now && reg.dshVersion !== now) reg.upgrade = { from: reg.dshVersion, to: now, lost };
    else if (lost) reg.upgrade = { from: reg.dshVersion, to: now, lost };
    else reg.upgrade = null;
    reg.restartNeeded = false;
    reg.dismissedProblems = (reg.dismissedProblems ?? []).filter((id) => id !== 'restart'); // the next one is new
    save(reg);
    return reg;
  }

  async function state(ops, { fresh = false } = {}) {
    // Capture the op status *before* reading the registry: if an op finishes
    // while this request computes git stats, the response still says "running"
    // and the client polls again, instead of pairing "idle" with stale data.
    const op = ops?.current() ?? null;
    const lastOp = ops?.last() ?? null;
    await checkReapplySessions().catch(() => {}); // a broken registry is reported below
    let reg;
    try {
      reg = load();
    } catch (err) {
      if (!(err instanceof RegistryError)) throw err;
      // a broken registry must not take the whole manager down: say what is wrong and how to recover
      return { bootId: BOOT_ID, env: { profile: env.profile, dshHome: env.dshHome, root: env.root, dshVersion: env.dsh?.version ?? null, home: homedir() }, registryError: { code: err.code, message: err.message }, restartNeeded: false, upgrade: null, op, lastOp, plugins: [], quarantine: {} };
    }
    const issues = await reconcile(env, reg).catch(() => []);
    // each plugin's git inspection is independent: run them side by side (the screens poll this)
    // (at most STATE_GIT_CONCURRENCY at a time, and answered from a short-lived cache between mutations)
    const plugins = await mapLimit(Object.values(reg.plugins).sort((a, b) => a.name.localeCompare(b.name)), STATE_GIT_CONCURRENCY, async (p) => {
      let stats = null;
      let gs = null;
      try { gs = await inspector.inspect(p, { fresh }); stats = gs && { changedVsOriginal: gs.changedVsOriginal, uncommitted: gs.uncommitted, head: gs.local, notApplied: gs.notApplied }; } catch (err) { stats = { error: err.message }; }
      const live = currentSnapshot(env, p.name);
      let workSession = null;
      try { workSession = pendingWorkSession(env.repoDir(p.name), p.name); } catch (err) { workSession = { error: redact(err.message) }; }
      const status = deriveStatus(p, { stats, upgrade: reg.upgrade, issues });
      // Local Plugins has no Unlink; `untouched` means there is nothing of yours to apply
      const self = p.name === SELF ? { self: true, untouched: !p.applied && !stats?.uncommitted && Boolean(stats?.head) && String(p.stockSha).startsWith(stats.head) } : {};
      if (self.self) status.allowed = [...new Set([...status.allowed.filter((a) => a !== 'restore'), 'delete'])];
      if (reapplyBusy(p.reapply)) status.allowed = status.allowed.filter((a) => a !== 'commit'); // the tree is the agent's
      return { ...p, ...self, ...(p.reapply ? { reapply: { ...p.reapply, busy: reapplyBusy(p.reapply) } } : {}), source: p.source.type === 'git' ? { ...p.source, url: redactUrl(p.source.url) } : p.source, originalSpec: redactUrl(p.originalSpec), repo: env.repoDir(p.name), workSession, stats, liveSnapshot: live ? basename(live) : null, git: gs, status };
    });
    const problems = currentProblems({ restartNeeded: reg.restartNeeded, plugins });
    // mid-operation a problem can look solved for a moment, so nothing is forgotten then
    const dismissed = op ? reg.dismissedProblems ?? [] : forgetSolved(problems);
    return {
      apiVersion: API_VERSION,
      bootId: BOOT_ID,
      env: { profile: env.profile, dshHome: env.dshHome, root: env.root, trashDir: env.trashDir, dshVersion: env.dsh?.version ?? null, home: homedir() },
      restartNeeded: reg.restartNeeded,
      problems: problems.map((x) => ({ ...x, dismissed: dismissed.includes(x.id) })),
      upgrade: reg.upgrade,
      op,
      lastOp,
      plugins,
      quarantine: reg.quarantine ?? {},
      settings: reg.settings,
      effectiveSettings: { keepSnapshots: keepSnapshots(reg), keepFromEnv: Boolean(Number(process.env.LPM_KEEP_SNAPSHOTS)) },
      notices: (reg.notices ?? []).filter((n) => !n.dismissed),
      issues,
    };
  }

  function installed() {
    const reg = load();
    const deps = env.profilePackageJson().dependencies ?? {};
    const profile = Object.entries(deps)
      .filter(([n, spec]) => n !== SELF && !reg.plugins[n] && !String(spec).startsWith('link:'))
      .map(([n, spec]) => {
        let version = null;
        try { version = readJson(join(env.profileDir, 'node_modules', n, 'package.json')).version; } catch { /* not installed */ }
        return { name: n, spec, version, ...(hasUrlPassword(spec) ? { secret: true } : {}) };
      });
    const core = env.listCorePackages().filter((n) => !reg.plugins[n]);
    return { profile, core };
  }

  async function commits({ name }) {
    getPlugin(load(), name); // 404 for unknown plugins instead of a raw git error
    return { commits: await recentCommits(env.repoDir(name)) };
  }

  function agentDraft({ name, mode = 'work' }) {
    const reg = load();
    const p = getPlugin(reg, name);
    if (mode === 'conflict' && !p.pending) throw fail(`There is no pending update for ${name}, so there is nothing to resolve. Nothing was changed.`);
    if (mode === 'squash' && p.pending) throw fail(`${name} has an unfinished update. Finish or abort it before cleaning up the history. Nothing was changed.`, 409);
    return createAgentDraft({ env, reg, plugin: { ...p, name }, mode });
  }

  async function recordWorkSession({ name, sessionId, base }) {
    const p = getPlugin(load(), name);
    const current = await revParse(env.repoDir(p.name), 'local');
    if (base && base !== current) {
      throw fail('The plugin changed before the Work on it session opened. Refresh this page and start the session again; no feature binding was recorded.', 409);
    }
    return recordFeatureWorkSession(env.repoDir(p.name), p.name, sessionId, current);
  }

  function features({ name }) {
    const p = getPlugin(load(), name);
    return { features: listFeatures(env.repoDir(p.name), p.name) };
  }

  async function featureDraft({ name, featureIds }) {
    const p = getPlugin(load(), name);
    const selected = loadSelectedFeatures(env.repoDir(p.name), p.name, featureIds);
    return createFeatureDraft({ env, plugin: p, features: selected });
  }

  const api = {
    boot,
    startup,
    healthy,
    cleanExit,
    repair,
    deletePlugin,
    diskUsage,
    cleanup,
    setSettings,
    dismissNotice,
    dismissProblems,
    state,
    installed,
    commits,
    agentDraft,
    recordWorkSession,
    features,
    featureDraft,
    reapplyDraft,
    claimReapply,
    reapplyRunning,
    reapplyStarted,
    reapplyFailed,
    prepareReapply: async ({ name }, log) => {
      await checkReapplySessions(); // a finished agent does not block the next one
      // refused outside withPlugin: a second click is not an error of the plugin
      if (reapplyBusy(toReapply(load(), name).reapply)) throw Object.assign(fail(`A Reapply of ${name} is already running. Wait for its agent to finish. Nothing was changed.`, 409), { code: 'REAPPLY_RUNNING' });
      return withPlugin(name, (p) => prepareReapply(p, log));
    },
    reset,
    migrate,
    addNew,
    checkUpdates,
    prepareSquash: ({ name }, log) => withPlugin(name, (p) => prepareSquash(p, log)),
    prepareFeatures: ({ name }, log) => withPlugin(name, (p) => prepareFeatures(p, log)),
    reapplyAll,
    update: ({ name, allowScripts, alwaysAllow }, log) => withPlugin(name, (p) => updatePlugin(p, log, { allowScripts, alwaysAllow })),
    finish: ({ name, allowScripts, alwaysAllow }, log) => withPlugin(name, (p) => finishUpdate(p, log, { allowScripts, alwaysAllow })),
    setTrust: ({ name, trust }, log) => withPlugin(name, async (p) => { if (trust) await grantTrust(p); else { p.trustScripts = false; p.trustedPublisher = null; p.trustedOrigin = null; } log(trust ? `${name}: scripts always allowed` : `${name}: trust revoked — scripts need permission again`); return { trustScripts: p.trustScripts }; }),
    abort: ({ name }, log) => withPlugin(name, (p) => abortUpdate(p, log)),
    apply: ({ name, ref, allowScripts, alwaysAllow }, log) => withPlugin(name, (p, reg, after) => applyPlugin(p, reg, { ref, allowScripts, alwaysAllow, captureFeatures: true }, log, after)),
    // `emergency` is scripts/undo.mjs, for a manager that cannot be used: no request can set it
    restore: ({ name }, log, { emergency = false } = {}) => {
      if (name === SELF && !emergency) return Promise.reject(Object.assign(fail(`${SELF} cannot be unlinked, only deleted. Nothing was changed.`, 409), { code: 'NO_UNLINK' }));
      return withPlugin(name, (p, reg, after) => { assertRunsHere(p); return restorePlugin(p, reg, log, after); });
    },
    commit: async ({ name, message }, log) => {
      await checkReapplySessions(); // a finished agent does not block it
      // the agent commits with git itself; refused outside withPlugin, like a second Reapply click
      if (reapplyBusy(load().plugins[name]?.reapply)) throw Object.assign(fail(`A Reapply of ${name} is running, so its files may be half rebuilt. Wait for its agent to finish, or stop its session, then Commit. Nothing was changed.`, 409), { code: 'REAPPLY_RUNNING' });
      return withPlugin(name, (p) => commit(p, { message }, log));
    },
    applyDep: ({ name, dep, range, allowScripts, alwaysAllow }, log) => withPlugin(name, (p, reg, after) => applyOverrides(p, reg, { dep, range, allowScripts, alwaysAllow }, log, after)),
    setDep: ({ name, dep, range }, log) => withPlugin(name, (p) => setDepOverride(p, { dep, range }, log)),
  };
  // Every entry point that can change a repo (or the registry facts derived from one) drops the
  // cached git state when it finishes, so the UI never shows pre-action numbers after an action.
  const READ_ONLY = new Set(['state', 'installed', 'commits', 'agentDraft', 'recordWorkSession', 'features', 'featureDraft', 'reapplyDraft', 'claimReapply', 'reapplyStarted', 'reapplyFailed', 'diskUsage', 'dismissNotice', 'dismissProblems', 'setSettings', 'healthy', 'cleanExit']);
  for (const [key, fn] of Object.entries(api)) {
    if (READ_ONLY.has(key)) continue;
    api[key] = (...args) => {
      inspector.invalidate();
      let result;
      try { result = fn(...args); } catch (err) { inspector.invalidate(); throw err; }
      if (typeof result?.then !== 'function') { inspector.invalidate(); return result; }
      return result.finally(() => inspector.invalidate());
    };
  }
  return api;
}
