// Crash-loop protection for freshly applied code.
//
// After an Apply, the plugin is "on probation". The first boot afterwards starts a
// 60-second health timer; surviving it ends probation. Each process that boots during
// probation is recorded. If dsh starts AGAIN inside that window and every recorded
// process is gone, one of them without our clean-shutdown hook having run, the new
// code crashed dsh. Not a crash: another dsh is still running the code, the machine
// has restarted since, or the process belongs to a profile that does not load it.
//
//
// The revert is recorded before it starts (`p.revert`) and its first step takes the bad
// code out of dsh without yielding, so a plugin that kills dsh cannot stop it: the next
// start finds the record and finishes.
//
//   0. the crashing code is taken out of dsh
//   1. user's work is rescued (git stash + rescue branch; `local` is never rewritten)
//   2. core package -> the original dsh package comes back
//      profile      -> the newest upstream release that passes the load check goes live
//   3. if that fallback crashes too -> the plugin is taken out of dsh and marked disabled;
//      the card offers only "Work on it" until a new commit is applied.
//
// A manager that cannot load at all (dsh dies before plugins start) cannot run this;
// scripts/undo.mjs is the out-of-band answer for that case.
import { existsSync } from 'node:fs';
import os from 'node:os';
import { out, revParse } from './git.js';
import { deployCommit } from './deploy.js';
import { coreLinked, linkProfile, removeFromProfile, removeFromProfileNow, unlinkCore } from './link.js';
import { addNotice, rescueWork } from './recovery.js';
import { isCrash, pidAlive } from './txn.js';

export const HEALTH_MS = () => Number(process.env.LPM_HEALTH_MS) || 60_000;

/** `extra.profile`: the only profile that loads the plugin (unset for core packages: all do). */
export function startProbation(p, sha, extra = {}) {
  delete p.revert; // new code is live: nothing is left to undo
  p.probation = { sha, since: Date.now(), procs: [], ...extra };
}

/**
 * Called once per process start. Mutates `reg`; returns the plugins whose last
 * deployment looks like it crashed dsh, and the ones now being watched.
 */
export function noteBoot(reg, { profile, listed = () => true, pid = process.pid, now = Date.now() } = {}) {
  const crashed = [];
  const watching = [];
  const machineStart = now - os.uptime() * 1000;
  for (const p of Object.values(reg.plugins)) {
    const rv = p.revert;
    if (rv) {
      // an unfinished revert is finished, unless the dsh doing it is still running
      const owned = rv.pid !== pid && rv.at >= machineStart && pidAlive(rv.pid);
      if (!owned && (!rv.profile || rv.profile === profile)) {
        Object.assign(rv, { pid, at: now });
        crashed.push(p.name);
      }
      continue;
    }
    const pr = p.probation;
    if (!pr || !p.applied) { if (pr) p.probation = null; continue; }
    if (pr.profile && pr.profile !== profile) continue;
    // you removed it from the profile yourself: a revert would link it back in
    if (!listed(p)) { p.probation = null; continue; }
    // a registry written by 0.3.0 records only the last start, not which process it was
    const procs = pr.procs ?? (pr.boots && !pr.cleanExit ? [{ pid: null, at: pr.lastBootAt }] : []);
    // our own pid on record is a dead process whose number we were given
    const running = procs.filter((x) => x.pid && x.pid !== pid && x.at >= machineStart && pidAlive(x.pid));
    if (!running.length && procs.some((x) => x.at >= machineStart && now - x.at < HEALTH_MS())) {
      p.revert = { sha: pr.sha, fallback: Boolean(pr.fallback), profile: pr.profile, pid, at: now };
      p.probation = null;
      crashed.push(p.name);
      continue;
    }
    pr.procs = [...running, { pid, at: now }];
    watching.push(p.name);
  }
  return { crashed, watching };
}

/** The health timer fired: the code survived. */
export function markHealthy(reg, names) {
  let n = 0;
  for (const name of names) if (reg.plugins[name]?.probation) { reg.plugins[name].probation = null; n++; }
  return n;
}

/** Graceful shutdown: a restart the user asked for is not a crash. */
export function markCleanExit(reg, pid = process.pid) {
  for (const p of Object.values(reg.plugins)) {
    if (p.probation?.procs) p.probation.procs = p.probation.procs.filter((x) => x.pid !== pid);
  }
}

/**
 * Stop dsh loading the code that crashed it. It does its work before it first yields, so
 * nothing else in this dsh can interrupt it. What cannot be done that way (no backup of a
 * built-in package, hand edits to keep first) is left to revertCrashed().
 */
export function takeOut(env, p, log) {
  if (p.kind === 'core') {
    if (p.core.backup && existsSync(p.core.backup)) unlinkCore(env, p, log).catch((err) => log?.(err.message));
    if (!coreLinked(env, p)) p.applied = false;
  } else if (removeFromProfileNow(env, p, log)) {
    p.applied = false;
  }
}

/**
 * Undo a deployment that crashed dsh. `ctx` supplies the manager's trust/retention helpers.
 * Mutates `p` and `reg`; the caller saves.
 */
export async function revertCrashed(env, reg, p, ctx, log) {
  const pr = p.revert;
  const crashedSha = pr?.sha ?? p.deployedSha;
  const localHead = await revParse(env.repoDir(p.name), 'local');
  const rescued = await rescueWork(env, p, { op: 'update' }, log);
  p.probation = null;
  let mode;
  let detail = '';

  if (p.kind === 'core') {
    await unlinkCore(env, p, log);
    p.applied = false;
    mode = 'original';
    detail = 'The original dsh package is back.';
  } else if (pr?.fallback) {
    await removeFromProfile(env, p, log);
    p.applied = false;
    p.disabled = true;
    mode = 'disabled';
    detail = 'The previous release crashed too, so the plugin was taken out of dsh.';
  } else {
    const candidates = (await out(env.repoDir(p.name), ['rev-list', '-n', '6', 'upstream'], { allowFail: true }).catch(() => '')).split('\n').filter(Boolean).filter((s) => s !== crashedSha);
    for (const sha of candidates) {
      try {
        await deployCommit(env, p, sha, log, { allowScripts: await ctx.trustHolds(p, log), keep: ctx.keep(reg) });
        await linkProfile(env, p, log);
        p.applied = true;
        p.deployedSha = sha;
        startProbation(p, sha, { fallback: true, profile: env.profile });
        mode = 'fallback';
        detail = `Release ${sha.slice(0, 12)} (newest upstream version that passes the load check) is live instead.`;
        break;
      } catch (err) {
        if (isCrash(err)) throw err;
        log?.(`release ${sha.slice(0, 12)} is not usable: ${err.message.split('\n')[0]}`);
      }
    }
    if (!mode) {
      await removeFromProfile(env, p, log);
      p.applied = false;
      p.disabled = true;
      mode = 'disabled';
      detail = 'No earlier release passed the load check, so the plugin was taken out of dsh.';
    }
  }

  delete p.revert;
  p.lastCrash = { sha: crashedSha, localHead, at: Date.now(), mode };
  reg.restartNeeded = true;
  addNotice(reg, {
    kind: 'crash-revert',
    plugin: p.name,
    mode,
    title: mode === 'disabled' ? `${p.name} was disabled because it crashed dsh` : `${p.name} crashed dsh and was reverted`,
    message: `${p.name} (${String(crashedSha).slice(0, 12)}) made dsh restart within ${Math.round(HEALTH_MS() / 1000)} s of being applied. ${detail} ${rescued ? `Your work is safe: ${rescued.summary}. ` : ''}Use "Work on it" to fix it with an agent, then Apply again.`,
    rescued,
  });
  return { mode, rescued };
}
