# Recovery

The invariant: **at every point where the process can die, you have the previous valid deployment or the new valid one, and the next start can detect and fix everything in between.**

## The journal

Every mutation that touches the live install writes `.txn/<id>.json` first, advances `phase` after each durable step, and deletes it only after the registry has been saved.
A journal entry found at start means a process died. `Repair installation` (and every start) reads it:

| Operation | Phases | If the process died after… | Recovery |
|---|---|---|---|
| **apply** | `begin → snapshot → prepared → activated → linking → (core-backup) → linked` | *begin…prepared* | nothing live changed; the unfinished snapshot is swept (it is rebuilt on the next Apply) |
| | | *activated, linking* | the stable link points at a finished snapshot; dsh still uses the old link or none; run Apply again |
| | | *core-backup* | the original package was moved to `.backup/` and nothing replaced it → **it is moved back** (dsh never stays without the package); your work is rescued first |
| | | *linked* (registry not saved) | the registry is brought up to date from the facts (link + finished snapshot) |
| **restore** | `begin → restoring → restored` | *restoring* | a core package folder that was unlinked but not yet restored is moved back from `.backup/`; a profile plugin that is still linked stays active |
| **delete** | `begin → snapshots → moving → moved` | *moving* | nothing moved; the plugin is intact |
| | | *moved* | the repo is in `.trash/`; the plugin is removed from the list and you are told where the repo is |

Also swept on every start: temp links/files of dead processes (`*.tmp-<pid>-…`), abandoned `.adding-*` downloads, unfinished snapshots of tracked plugins that nothing links to. **Never** deleted: repos, backups, stashes, branches, anything a stable link points at, anything belonging to something this plugin does not track.

## Crash loop (a freshly applied plugin makes dsh restart)

After an Apply the plugin is on *probation*. The first start afterwards runs a 60 s health timer (`LPM_HEALTH_MS`); surviving it ends probation. A second start inside that window, when every dsh started since the Apply is gone and one of them did not shut down cleanly, means the new code crashed dsh.

A shutdown is clean when dsh exits with code 0 (SIGTERM, restart) or 130 (Ctrl-C). Any other exit counts, including the exit 1 that dsh uses after an uncaught error, even though it disposes its plugins first. So does a start that fails after this plugin has loaded, whatever the cause: the next start within the window reverts. A start on a port already in use does not count, because this plugin never loads in it.

These are not crashes, so nothing is reverted:

* another dsh on the same home is still running (a second window or port), even if the newest one then dies;
* a dsh of a profile that does not load the plugin (built-in overrides are loaded by every profile);
* the machine restarted in between (power loss, forced restart);
* the plugin was removed from the profile with `dsh plugin remove` (it stays removed and shows as Link lost);
* the terminal dsh ran in was closed (SIGHUP), or dsh was stopped with Ctrl-C or SIGTERM.

Force-killing dsh (`kill -9`) inside the window cannot be told apart from a crash, and is treated as one.

For a real crash:

The revert is recorded before it starts, and its first step takes the crashing code out of dsh (built-in package → original back; third-party plugin → `dsh plugin remove`) before anything else in that dsh can run. If dsh dies, or is closed, before the rest is done, the next start finishes it, however much later.

Then:

1. your work is saved: uncommitted edits → `git stash` (`lpm rescue …`), committed work → branch `lpm-rescue/<time>`. `local` is never rewritten.
2. built-in package → the original comes back from `.backup/`. Third-party plugin → the newest upstream release that passes the load check goes live.
3. if that crashes too → the plugin is taken out of dsh (`dsh plugin remove`) and marked **DISABLED**.
4. a popup says what happened; **Work on it** opens an agent session with the stash/branch names and the rules.

This only works if the manager itself loads. If dsh cannot start at all, use the terminal:

```bash
node ~/.dsh/local-plugins/.undo/scripts/undo.mjs --list
node ~/.dsh/local-plugins/.undo/scripts/undo.mjs --all     # restore every original
node ~/.dsh/local-plugins/.undo/scripts/undo.mjs --reset   # every plugin to its stock latest release
```

Every dsh start copies the script there. It acts on `--home <dir>` (default `$DSH_HOME`, else `~/.dsh`; with another home, change the path too) and `--profile <name>` (default `web`). Write options with a space: an option it does not know is refused and nothing changes.

## Repair installation

Safe to run any time, safe to repeat. It: tightens folder permissions, adopts repos found on disk but not listed, sweeps stale artifacts, finishes/rolls back journal entries, adopts live deployments made by v0.1 (provably the registry's commit and passing the load check), then reconciles:

| Finding | Fixed automatically? |
|---|---|
| registry says deployed `X`, live snapshot is `Y` | yes — the registry follows the facts |
| stable link missing/dangling but the finished snapshot exists | yes — re-pointed |
| stable link is a real directory/file | no — reported, never replaced |
| live snapshot has no "finished" marker and is not provably intact | no — reported |
| core package folder missing | yes if the backup exists (restored), otherwise reported |
| repo missing | no — restore it from a backup or the trash |
| backups/snapshots belonging to nothing tracked | reported only |

A **corrupt registry** is copied to `registry.json.corrupt-<time>` and rebuilt from the repos (a plugin dsh is running comes back *applied*, a built-in one with its `.backup/` original; the rest come back *not applied* and Apply re-links them; dependency overrides, the pin and a profile plugin's old version spec are not recovered, so Unlink installs the latest release). A registry from a **newer** version is refused untouched.

## Rollback

*Deploy exact commit…* applies any commit of `local`. The previous deployment is always kept; older ones are kept up to `settings.keepSnapshots` (default 3, `LPM_KEEP_SNAPSHOTS` overrides) and rebuilt from git if missing. A failed rollback leaves the current deployment live; repeating one is a no-op.
