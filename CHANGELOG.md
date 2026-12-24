# Changelog

## 0.4.2 — 2026-12-24

No change to what the plugin does in dsh.

### Changed
- **`scripts/undo.mjs` and `scripts/self-deploy.sh` no longer default to `~/.dsh` when a coding agent runs them** (`CLAUDECODE` is set): set `DSH_HOME`, or pass `--home` to `undo.mjs`. In your own terminal they behave as before.

### Development
- `npm test` runs with a temporary `HOME` and `DSH_HOME`.
- `npm run release:pack` builds the package from a pushed tag.
- The browser suite runs spec files in parallel on free ports.
- `CODING_STANDARDS.md` lists what a review checks for automatic and destructive actions.

## 0.4.1 — 2026-12-24

### Fixed
- **Commit waits for a running Reapply.** While the agent works, the card no longer offers **Commit** and the request is refused, so a half-rebuilt tree is not saved. The agent still commits with git.
- **A reinstall with an exact version pin gets your version back** after an Update too, instead of showing **Link lost**.
- **Upgrading Local Plugins with `dsh plugin add` updates its repo.** At the next start the installed release becomes `upstream`; with no commits of your own `local` follows it, otherwise the card offers **Update**. Your old version is not switched back over it.
- A crash revert no longer links back in a plugin you removed with `dsh plugin remove`; it stays out and shows as Link lost.
- **Unlink** and **Delete** respect other dsh profiles: Unlink is refused in a profile that does not run your version while another does (it installed the plugin there), and Delete is refused while another profile runs it (it removed the version that profile loads).
- A plugin recorded by 0.3.x without a profile no longer stays waiting for a reset after a dsh upgrade: it is returned to stock and offers **Reapply**. If the profile no longer lists it, nothing is installed.
- A plugin installed from a release tarball address (`.tgz`, `.tar.gz`) returns to the latest npm release after a dsh upgrade; the address was treated as a git repository and the return failed.

### Documentation
- [Troubleshooting](docs/troubleshooting.md) says how to Unlink a git plugin added before 0.4.0 whose original spec a registry rebuild cannot recover. It is not recorded anywhere reliable, so it is not guessed.

### Security
- **Adding a git address that carries a password or token now warns** that it is saved in plain text on disk, in the Add dialog (New from origin and Migrate) and in the operation log. Adding still works; SSH addresses do not warn.

## 0.4.0 — 2026-12-23

Publish 0.3.1 first: npm has 0.3.0, which does not work on dsh 0.3.

### Added
- **After a dsh upgrade, plugins return to stock** at the first start: third-party plugins to their latest release, built-in ones to what the new dsh ships. Repos and commits are kept.
- **After a reinstall of the same dsh, your Running versions are switched back on** at the first start, with no agent. A plugin you removed with `dsh plugin remove`, or installed another version of, is left as it is and shown as Link lost.
- **`undo.mjs --reset`** does the reset from a terminal when dsh will not start. A Local Plugins that cannot load is taken out of dsh, and the way to retry is printed.
- **Reapply.** After a dsh upgrade, a plugin whose changes were running offers **Reapply**: one click opens an agent and sends it a prompt with your commits (uncommitted edits are committed first), your captured features, the new dsh and the latest release. The agent commits; you review and **Apply**. One Reapply runs at a time per plugin; what an interrupted one left half done is kept in a `git stash`, never committed.
- **A changed Local Plugins is reapplied without a click** at the first page load after the upgrade. If the agent cannot run, it stays stock, the Attention card says why, and **Reapply** tries again.
- **Attention card.** Problems that need you (a restart needed, a conflicted, broken or disabled plugin) are listed in one card on any dsh page, with **Restart dsh web** when a restart is needed. **Dismiss** is remembered until a new problem appears. A newer release is still announced by a short toast.
- **Local Plugins is listed as a local plugin** from the first start, with a repo made from the installed package and no changes of yours. It has no **Unlink**.
- **Local Plugins applies its own changes.** Before a new version of it goes live it is started on an empty dsh home; one that could not manage your plugins is refused and the working one stays.
- **Delete Local Plugins entirely.** Every other plugin goes back to stock, Local Plugins leaves dsh, and all repos move to the trash folder, which the confirmation shows. Nothing is erased.

### Fixed
- **Migrate keeps a git install on git.** A plugin installed from git at a `#tag`, `#branch` or `#commit` was silently migrated from npm. It is now migrated at that ref, or Migrate refuses and says why.
- **Unlink after a registry rebuild** no longer installs `<name>@latest` for a git-origin plugin, which could fail or bring in an unrelated npm package. The original spec is now also recorded in the plugin's repo; for a repo added by an earlier release Unlink refuses and says how to reinstall the original yourself.
- **Migrate warns about hand edits a build may overwrite.** For a plugin that builds itself at Apply, an operation log warning and a notice name the edited files.
- **Captured features include the agent's replies** from the dsh session.
- **Saving an override** no longer leaves the previous "Verified" message in the dialog.
- **Delete Local Plugins** no longer touches another dsh profile: it refuses while another profile runs a tracked version, and never installs a plugin from elsewhere into this one.
- A **Reapply** agent cut off by a restart is shown as failed and can be retried; **Restart dsh web** waits for a running one, and the automatic one starts after the restart.

## 0.3.1 — 2026-12-23

### Security
- **A password or token in a git address stays with git.** It is now kept out of everything the Local Plugins page receives, the running and recent operations and their logs, error messages, notices, agent prompts and the operation log. Entries an earlier release wrote to the operation log are cleaned at the next start. If you used such an address before, consider replacing the token. The stored address itself is unchanged, so fetching keeps working.

### Fixed
- **Works on dsh 0.3** (tested on 0.3.0-rc.4) as well as 0.2.2-rc.5. 0.3.0 refused to serve its API on dsh 0.3, where dsh authenticates the request itself.
- **dsh 0.2: settings can be saved after a crash revert.** The reverted plugin could not import dsh's packages until a restart (`ERR_MODULE_NOT_FOUND … @deepseek-ai/dsh-tools`), and dsh then refused to save settings, so the Preview Notice could not be acknowledged. A deployed snapshot now links its `@deepseek-ai` peer dependencies to the copy dsh runs.
- **An operation no longer fails now and then with `index.lock: File exists`.** Reading a plugin's state could refresh its repo's git index just as Save, Apply or Remove override was committing.
- **Work on it fills the new session's prompt every time.** dsh drops an unshown session's draft when nothing holds the session; it is now held until the session is shown. The crash pop-up now stays and says why when it cannot open a session, instead of closing silently.
- **Captured features include what you asked for.** A feature's summary had none of the requests from its dsh session: it now lists them, without the context dsh adds to the conversation, and the feature is described by your latest one. A session is also read when the path to the plugin repo goes through a link. Features captured before this keep their old summary.
- **A Deploy features session leaves your repo on `local`**, so Commit, Apply and Update keep working. The agent now rebuilds in a separate worktree. A repo an earlier session left on a replay branch goes back to `local` at the next action; uncommitted edits there are named and left alone.
- **A plugin whose uncaught error takes dsh down is now reverted.** dsh disposes its plugins before it exits 1, which was recorded as a clean shutdown. Only an exit with code 0 or 130 is one now.
- **Finish update** no longer reports "merged" when the merge was aborted or reset in the update worktree.
- **Finish update** needs every conflicted file marked resolved (`git add` to keep, `git rm` to delete), including deleted and binary files, which have no conflict markers; hand-resolved files need this too. It now refuses a renamed package or unsupported manifest after a conflict, as after a clean update.
- **A plugin with a conflicted update can be unlinked**, from the UI and with `undo.mjs`. The unfinished update and your conflict resolutions are kept, to finish or abort later.
- **Clean up** keeps the running and the previous version at any retention setting (at "keep 1", or after deploying an older commit, the rollback version could be deleted).
- **Clean up** keeps a trial-merge folder that may hold your conflict resolutions when no Update tracks it any more (for example after a registry rebuild).
- **A crash revert completes even if dsh dies during it.** It is recorded before it starts and takes the crashing code out of dsh first; the next start finishes the rest. `undo.mjs` also restores a plugin whose revert is unfinished. Before, a plugin that killed dsh quickly could keep it in a crash loop.
- **Reapply all** only switches Link lost plugins back to their **Running version**: it no longer checks origins, merges updates or commits, so a rollback stays in effect and a conflict or an offline origin cannot leave a plugin off. If any plugin cannot be restored it stays **Link lost**, the banner stays and the operation reads as failed, with the reason per plugin. When the dsh version has changed, built-in plugins are left stock and the result says so (interim rule).
- A healthy plugin is no longer reverted because a second dsh started on the same home, because a dsh of another profile started, because the machine restarted, or because dsh's terminal was closed, within 60 s of a start after Apply.
- **The emergency undo command exists after a normal install.** Every dsh start installs it as `~/.dsh/local-plugins/.undo/scripts/undo.mjs`; the path the docs gave before was only created by `self-deploy.sh`.
- `undo.mjs --home <dir>` now changes only that home: its `dsh plugin` calls wrote to the default home. Unknown options and missing values are refused instead of ignored.
- **Apply override** no longer leaves its journal entry open, which made the next start report an interrupted Apply that had in fact succeeded.
- **Delete** checks what dsh really loads, not only the record (for example after a registry rebuild). A plugin dsh still uses is not deleted: its card shows **Applied**, so you can **Unlink** first.
- A **registry rebuild** recognises plugins dsh is really running: they show **Applied**, and a built-in plugin keeps the backup and version **Unlink** needs.
- **Unlink** of a built-in plugin builds the replacement before removing your version. Offline, or with no usable backup, it fails and dsh keeps the package it has.
- A partly failed **Apply** now records what dsh will actually load. If it failed after switching to the new commit, the card shows **Applied** with that commit (so **Unlink** works and **Delete** is refused); a built-in package the Apply had moved aside is put back.
- **Migrate keeps hand edits for git-origin plugins too.** Edits made to the installed copy are committed onto `local`; publishing differences (files a package does not ship, a rewritten `package.json`) are not mistaken for edits when the published copy can be fetched.
- A real installed folder is copied to `.backup/` before Apply, Reapply all, Unlink or a crash revert replaces it, and a new backup of a built-in package no longer overwrites an earlier one.

### Added
- A browser suite (`npm run test:browser`) that drives an isolated dsh 0.2.2-rc.5 (Cordis 4.1) and the latest release, 0.3.0-rc.4 (Cordis 4.2), with a local fake model for agent flows.
- **Deploy features.** A Work-on-it session is bound to its starting commit, and the next normal Apply captures an immutable feature record: exact patch, touched files, commit metadata, redacted full session context and a readable summary. One or many captured features can be selected in a modal and handed to a Creator-mode agent; the separate **Deploy exact commit…** path remains deterministic and unchanged.
- Shared server/client action and API compatibility contract. Unknown versions are read-only, and optional Settings navigation and agent-session capabilities degrade explicitly instead of failing the whole client.
- Operation history is restored from a compact JSONL log after restart, retaining status, action, commit/snapshot metadata and static recovery advice without persisting arbitrary request, result, error or log data.
- `mapStaged` concurrency primitive.

### Changed
- **Apply, Update and Dependency overrides no longer commit your files.** With uncommitted edits they change nothing, list the files and offer **Commit** (error code `UNCOMMITTED_EDITS`). Deploying an exact commit is unaffected. Finish update keeps unrelated uncommitted edits as they are, and refuses, keeping your resolution, if the update would overwrite them.
- Replaced the **Local plugins** sidebar button with an update-available toast (dsh `shell.overlay` slot). Crash popups still appear.
- Lower idle cost. `state` answers the per-plugin git facts from a 20 s cache (override with `LPM_GIT_CACHE_TTL_MS`, `0` disables), dropped whenever an operation starts or finishes; at most 4 repos are inspected at once. `state` takes an optional `{ "fresh": true }` to bypass the cache (the web client sends it for user-driven reads, not for timer polls). The web client skips idle polls while the tab is hidden. The startup update check runs 4 origins at a time instead of one by one. Response shapes are unchanged.
- Split client host/state adapters and agent-draft construction into focused modules while preserving the public manager and Cordis entrypoint contracts. Response shapes are unchanged.

### Known issues
- After **Save override**, the Dependency overrides dialog still shows the check of the previous **Apply override**. The card correctly says the new override is not applied.

## 0.3.0 — 2026-10-22

### Added
- **Squash my changes.** An agent (Creator mode) collapses all your commits on `local` into one commit on top of the original release, so the next update merges cleanly. It makes a `lpm-backup/pre-squash-*` branch first, refuses while an update is unfinished or when `upstream` is ahead, and must show that the code is byte-for-byte unchanged. The button appears when you have changes versus the original. API: `agentDraft` mode `squash`.
- **Apply override.** In Dependency overrides, one button saves the override, applies it and verifies it: the committed `package.json`, the live deployment and the installed dependency version must all agree. The dialog shows ✔ Verified or what is wrong. API: `applyDep`.

### Fixed
- The sidebar badge now opens Settings → Local Plugins when dsh's account package replaces the plain Settings button with an account menu.

## 0.2.1 — 2026-10-07

### Fixed
- `LICENSE` now contains the standard MIT text. The file shipped in 0.1.0 and 0.2.0 had a garbled warranty paragraph and was missing the standard limitation-of-liability clause, so GitHub could not recognise the license. The license itself (MIT, `package.json`) is unchanged.

### Added
- `screenshots.json`, so plugin storefronts can show the documentation screenshots.

## 0.2.0 — 2026-10-07

Hardening release. The architecture is unchanged: dsh only runs a commit, deployments are built aside and switched on atomically, `upstream` / `local` branches, a registry file. Everything below is about making it survive crashes, bad input and upgrades.

### Fixed
- **Restore original** reinstalls the exact original spec (`^1.4.2`, `~1.4`, `1.4.2`, a tag, a git or file spec), not `@latest`.
- A snapshot whose dependency failed to install (npm "succeeds" for a dangling `file:` link) is no longer activated.
- A release tag deleted in the origin no longer counts as "the newest release".
- Startup cleanup could remove the manager's own deployment; it now only touches unfinished snapshots of tracked plugins that nothing links to.
- Upgrading from v0.1 no longer shows every applied plugin as broken (live deployments made without a "finished" marker are adopted when provably intact).

### Added
- **Crash safety.** Every Apply/Restore/Delete is journaled; startup recovery finishes or rolls back whatever a dead process left, and sweeps stale temp files. Fault injection (`LPM_FAIL_AT=<stage>[:crash]`) is built in for tests.
- **Crash-loop protection.** If a freshly applied plugin makes dsh restart within 60 s, it is reverted: your work is saved (git stash + `lpm-rescue/*` branch), a built-in package gets its original back, a third-party plugin gets the newest upstream release that passes the load check, and if that crashes too the plugin is disabled. A popup explains what happened; "Work on it" opens an agent with the details.
- **Load check before going live**: entry files exist and every JS file parses (one process, parse only, nothing executes).
- **Script permission.** Install and build scripts are off by default; you are asked, once or always (bound to the npm publisher account / git origin).
- **Plugin states** (Not applied, Applied, Changes pending, Update available, Conflict, Link lost, Reapply required, Broken, Disabled), a transition table, and refusal of illegal actions with a reason.
- **Registry v2**: schema validation, versioned migrations (the v1 file is kept as `registry.json.v1.bak`), quarantine of bad entries, rebuild from the repos when the file is corrupt.
- **Repair installation**: reconciles registry ↔ filesystem ↔ git ↔ dsh install, repairs what is safe, reports the rest; adopts repos found on disk.
- **Git pins** (`url#tag`, `#branch`, `#commit`), **npm pins** (`name@1.2.3`, `name@tag`), readable errors for every origin failure, manifest and rename checks.
- **Delete local plugin** (repo moves to a recoverable `.trash`), **Unlink**, **disk usage**, **cleanup** with preview, **operation history**, configurable snapshot retention (`LPM_KEEP_SNAPSHOTS`), rollback target always kept.
- **API v2**: one error shape `{ code, message, details }`, JSON-only, fail-closed auth, idempotent Apply/Restore, documented in `docs/api.md`.
- Agent sessions ("Work on it", "Fix with agent") start in **Creator mode** (the `cordis` preset), falling back to Standard if a dsh has no such preset. Every agent prompt carries the same rules: work through git only, never touch `.deployed/`, the stable link, `.backup/` or the dsh install, never bypass the plugin manager, never discard changes you did not make, which commands are safe.
- Retention is a setting in the Disk usage panel; leftover trial-merge folders are reported and removed by Clean up; "Copy repo/worktree path" buttons; the operation log records the commit and snapshot each Apply produced.
- `scripts/undo.mjs`: put the originals back from a terminal when dsh cannot start.
- Docs: a use-case-first README with screenshots, plus architecture, state machine, recovery, security, API, development, troubleshooting, performance and a release checklist.
- `CONTRIBUTING.md`, `AGENTS.md` and a pull-request template (with an AI-assistance disclosure) for human and AI-agent contributors; CI on macOS (Node 26, required) and Ubuntu (Node 22 / 24 / 26, experimental).

### Changed
- **Breaking (internal API):** API errors are `{ ok: false, error: { code, message, details } }` (was a string).
- Errors say what happened, whether the current setup is safe, and what to do next.
- `rsync` is no longer required. Windows is refused with a clear message.
- Child processes run in their own process group; timeouts stop the whole tree (SIGTERM, then SIGKILL); output is capped at 8 MB per stream; secrets are redacted from every log line, error and URL.
- Registry paths are treated as untrusted; archives with escaping paths or symlinks are refused; managed folders are `0700`, files `0600`.
- Package no longer ships test scripts; `engines` is Node >= 26, `os` is macOS and Linux.

### Performance (measured, Apple M5, Node 26)
- Apply of a 3000-file plugin: 17.1 s → 0.46 s. `state()` with 20 plugins: 669 ms → 114 ms.

## 0.1.0
First version: migrate installed plugins into git repos, commit-only atomic deploys, updates from npm releases / git release tags with conflict handling, core package overrides, dependency overrides, agent sessions.
