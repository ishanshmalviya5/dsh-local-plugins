# Troubleshooting

Every failure in the UI shows **what happened**, **whether the current setup is safe**, and **what to do next**. These are the longer answers.

## A plugin won't apply
1. Open **Recent operations**, click the failed one, read the log (or *View logs* on the red panel). The card shows what dsh will load: **Applied** after a failed Apply means it failed only after switching to the new commit; **Unlink** takes you back.
2. *Permission needed* → the plugin wants to run a build or install script. Read what it lists; **Allow this time**, or **Always allow for this plugin**.
3. *load check failed* → a file does not parse or `package.json` points at a missing file. **Work on it**, fix, commit, Apply. The previous deployment stayed live.
4. *build exited 1* / *timed out* → fix the build (or retry if it was a network blip). Nothing half-built was switched on.
5. *dependency … is missing* → a dependency could not be installed (bad range, unreachable path). Check `dependencies`, or remove the override that points at it.

## My changes stopped running after a dsh upgrade
That is intended: at the first start on a new dsh version every plugin goes back to stock. Your repos and commits are kept. Press **Reapply** on the plugin's card, review the agent's commit, then **Apply**. If Reapply says it could not run, fix the reason it names and press it again. A plugin that could not be returned to stock is listed on the Attention card and tried again at the next start.

## A plugin's link disappeared ("Link lost" / "Reapply required")
dsh was reinstalled and reset its links, and switching your version back on at the first start failed. Click **Reapply all** in the banner (safe to repeat): it switches each plugin back to the version that was running, without looking for updates. The message gives the reason per plugin; fix it and run it again. If a built-in package folder vanished entirely, **Repair installation** restores it from `.backup/` first.

## An update stopped on a conflict
The card lists the files and the worktree (`~/.dsh/local-plugins/.work/<name>`). Resolve each listed file there, then mark it: `git add <file>` to keep it, `git rm <file>` to delete it (or use **Fix with agent**). Editing a file or removing its conflict markers is not enough, and deleted or binary files have no markers. Then **Finish update**. It runs the same checks as a clean update: a release that renames the package or needs a newer manifest is refused, and then **Abort** is the way out. **Abort** throws the trial merge away; your local branch is untouched either way. Nothing is deployed until you Apply. **Unlink** (or `undo.mjs`) still works while the update is stopped: dsh gets the original back and the worktree with your resolutions stays.

## An update check fails
`cannot reach the origin` / `cannot reach npm` → connection or access; nothing was changed. `the pinned tag … no longer exists` → the origin deleted it; your pinned copy is unchanged. `renamed upstream` → the origin published the package under a new name; add that package separately. `unsupported manifest` → update dsh-local-plugins.

## A broken deployment
**Deploy exact commit…** (rollback) applies any earlier commit. If dsh keeps restarting after an Apply, the plugin is reverted automatically (see [recovery.md](recovery.md)). If dsh cannot start at all:

```bash
node ~/.dsh/local-plugins/.undo/scripts/undo.mjs --reset   # every plugin to its stock latest release
node ~/.dsh/local-plugins/.undo/scripts/undo.mjs --all     # or: put back exactly what was installed before
```

## "The plugin registry cannot be read" / corrupt registry
Click **Repair installation**: the broken file is kept as `registry.json.corrupt-<time>` and the list is rebuilt from your repos (a plugin dsh is running comes back *applied*; the rest come back *not applied* and Apply re-links them). A registry written by a **newer** version is refused untouched: update dsh-local-plugins, do not edit it.

## Unlink says the original install spec is not recorded
This affects a git plugin added before 0.4.0, after the registry was rebuilt: nothing left on disk says which spec you installed it with (its `#tag` or branch is not known), so Unlink changes nothing rather than guess. Do it by hand:

1. The message shows your repo's origin address. Install the original from it, adding the `#tag` or `#branch` you used, if any: `dsh plugin --profile web add git+https://…` (or `github:owner/repo`). If you had installed it from npm, use that package name and version instead.
2. Press **Unlink** again: it finds the original in place and records that. **Delete** is then available.
3. Restart dsh web.

## Entries "set aside" (quarantine)
An entry that failed validation (bad kind/source, or paths outside the places this plugin manages) is kept but never used. The banner says why. Fix the file by hand or delete the entry; repos are untouched either way.

## Permission errors
The plugin needs write access to `~/.dsh/local-plugins` (it makes it private, `0700`) and, for **built-in dsh packages**, to the dsh install folder (usually the global npm `node_modules`). If dsh was installed with `sudo`, either fix the ownership of that folder or only track third-party plugins. The error always says which path and that the current deployment is unchanged.

## Delete or Unlink refused
**Delete** refused with the card turning **Applied**: dsh was still using your version, although the record said otherwise. **Unlink** it, then delete. **Unlink** of a built-in plugin failing changes nothing: reconnect and retry. If it says there is no backup and no recorded version, reinstall dsh to get the original back.

## "I deleted a plugin by mistake"
Delete moves the repo to `~/.dsh/local-plugins/.trash/<name>-<time>/`. Move it back to `~/.dsh/local-plugins/<name>` and click **Repair installation**: it is tracked again (not applied).

## Windows
Not supported: it needs symlinks and POSIX permissions. The plugin refuses to start there with a message. Use macOS, Linux or WSL.

## Disk space
**Disk usage** shows repos, snapshots, worktrees, backups and the trash. **Clean up old snapshots…** previews and removes only snapshots beyond the retention limit (`settings.keepSnapshots` in the registry, default 3, or `LPM_KEEP_SNAPSHOTS`); the running and the previous version are never removed, at any setting. A trial-merge folder that may hold conflict resolutions (for example after the registry was rebuilt) is kept too; delete it by hand once you no longer need it.

## Still stuck
`~/.dsh/local-plugins/logs/operations.jsonl` has one redacted line per operation (id, plugin, status, duration, error code). Include it and the failing operation's log from *Recent operations* (both are redacted). If you also share `registry.json`, first check that no git URL in it has credentials embedded: the file keeps the address exactly as you entered it, because it is needed to fetch.
