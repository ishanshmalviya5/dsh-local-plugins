# dsh-local-plugins

[![CI](https://github.com/ishanshmalviya5/dsh-local-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/ishanshmalviya5/dsh-local-plugins/actions/workflows/ci.yml)

**Customize any dsh plugin — even a built-in one — without losing your changes when things update, break or get reinstalled.**

![Settings → Local Plugins: every plugin you customize, its status in plain words, and the next action you probably want](docs/images/overview.png)

## What you can do with it

| You want to… | You click | You get |
|---|---|---|
| **Fix or tweak a plugin and keep the fix** | **+ Add → Migrate**, edit, **Commit**, **Apply** | Your change runs in dsh, and your commits are kept through updates, upgrades and reinstalls |
| **Take the author's new release without losing your tweaks** | **Update** | The new version *plus* your changes; if both touched the same lines you are asked, and nothing breaks meanwhile |
| **Go back** when a change misbehaves | **Deploy exact commit…** | Exactly the Git commit you select, with nothing replayed or rebuilt by an agent |
| **Rebuild features you developed with an agent** | **Deploy features…** → select → **Open in Creator mode** | A new agent gets the exact patches and saved session context, then prepares a commit for you to inspect and Apply |
| **Customize a built-in plugin** (for example a model provider) | the same steps | Your version runs; **Unlink** gives the original back |
| **Let an AI agent change a plugin** | **Work on it** | An agent opens inside that plugin's folder with the context filled in; you decide what gets applied |
| **Get your changes back after a dsh upgrade** | **Reapply** | An agent rebuilds your changes on the latest release; you review its commit and **Apply** |
| **Keep your history tidy** | **Squash my changes** | An agent turns your commits into one commit on the latest release, after making a backup branch |
| **Pin a dependency to a newer version** | **Dependency overrides → Apply override** | The override is saved, applied and checked: you see a ✔ only when it is really installed |
| **Try one exact version** | **+ Add**, `name@1.2.3` (or `…#v1.2.0`) | That version, and it stays put |
| **Stop customizing a plugin** | **Unlink**, then **Delete…** if you like | The original is back; your work is kept in a trash folder you can restore |
| **Keep your work somewhere else too** | it is an ordinary git folder: `~/.dsh/local-plugins/<plugin>` | add your own git remote and push |

And when something goes wrong, it tells you whether your setup is still safe and what to do next — it does not just say "failed".

![A failed Apply: nothing was switched on, and the panel says what to do next](docs/images/failure.png)

## After a dsh upgrade

A plugin edited against the old dsh may not work on the new one. So at the first start on a new dsh version every plugin goes back to **stock** (the author's latest release, or what the new dsh ships), and dsh works straight away. Your repos and commits are kept.

A plugin that was running your changes then offers **Reapply**: one click commits any uncommitted edits, opens an agent and sends it your commits to rebuild on the new release. Review its commit, then **Apply**.

![After a dsh upgrade: plugins are back to stock, and Reapply rebuilds your changes](docs/images/reapply.png)

A **reinstall** of the same dsh version is different: your running versions are switched back on at the first start, with no agent. If that fails for a plugin, it shows **Link lost** and **Reapply all** tries again.

## Local Plugins is one of your plugins

Local Plugins lists itself, so you can change it like any other. It has its own card, and:

* A new version of it is first started on an empty dsh home. One that could not manage your plugins is refused, and the working one stays.
* It cannot be unlinked, only deleted. **Delete Local Plugins…** returns every other plugin to stock, takes Local Plugins out of dsh and moves all repos to the trash folder. Nothing is erased.
* If you changed it, its Reapply after a dsh upgrade starts without a click, once dsh has been restarted and a page is open.

## Notices

When something needs you (a restart, a conflicted, broken or disabled plugin, a Reapply that could not run), one **Attention card** lists it on any dsh page, with **Restart dsh web** when a restart is needed. **Dismiss** hides it until a new problem appears. A newer release is announced by a short **update toast**.

![The Attention card: what needs you, with a Restart button](docs/images/attention.png)

## Install (2 minutes)

1. In a terminal (replace `web` with your profile name if you use another):
   ```bash
   dsh plugin --profile web add "github:ishanshmalviya5/dsh-local-plugins#v0.4.0"
   ```
2. Restart dsh web.
3. Open **Settings → Local Plugins**.

You need `git`, `npm` and Node 26 or newer, on macOS or Linux ([details](#compatibility--dsh-local-plugins-040)).

**Don't install it from npm yet.** npm still has 0.3.0, which does not work on dsh 0.3. Until 0.4.0 is published there, use the command above; to move to a later release, run it again with that release's tag.

## Your first customization

1. **+ Add → Migrate** and pick a plugin you already use. Anything you had already changed by hand is kept as your starting point.
2. Make your change — edit the files in `~/.dsh/local-plugins/<plugin>`, or press **Work on it** to have an AI agent do it with you.
3. **Commit**, then **Apply**, then restart dsh web. Apply, **Update** and **Dependency overrides** never commit for you: with uncommitted edits they stop, name the files and offer **Commit**.

That's the whole loop. Nothing changes in dsh until you click **Apply**, and if the new version can't be built or doesn't pass the checks, the old one simply keeps running.

## More stories

<details><summary><b>The author released a new version</b></summary>

Press **Check now** (it also checks shortly after dsh starts). A plugin with news shows **Update available**; click **Update**. Your changes and the new release are combined for you. If you and the author changed the same lines, the card lists those files and you choose: fix them and mark each one with `git add` (keep) or `git rm` (delete) in the worktree (or press **Fix with agent**, which asks the agent to do both), then **Finish update**, or **Abort** to forget the attempt. Your running plugin is untouched throughout; you decide when to **Apply**.

![A conflicting update: which files, and three safe choices](docs/images/conflict.png)
</details>

<details><summary><b>A change made things worse</b></summary>

Click **Deploy exact commit…** and pick the version that worked. If dsh crashes right after you applied something, it notices, takes that code out (a built-in plugin gets its original back, a third-party one the newest upstream release that loads), and shows a message — your edits are saved for you to fix with **Work on it**.

If dsh won't start at all, run this in a terminal to return every plugin to its stock latest release:

```bash
node ~/.dsh/local-plugins/.undo/scripts/undo.mjs --reset
```

`--all` instead puts back exactly what you had installed before. For another dsh home or profile, add `--home <dir>` or `--profile <name>`.
</details>

<details><summary><b>I'm customizing a built-in plugin and want out</b></summary>

**Unlink (restore original)** gives dsh the original, untouched plugin again. Your version stays listed (as **Not applied**), so you can switch it back on with **Apply** whenever you like.

With several dsh profiles, Unlink it in each profile that runs your version; Delete is refused until then.
</details>

<details><summary><b>I want to remove a plugin from the list</b></summary>

**Unlink** it first, then **Delete…** and type its name. Your work is moved to `~/.dsh/local-plugins/.trash/`, not erased. Move the folder back and press **Repair installation** to bring it back.

Local Plugins itself has no Unlink; see [Local Plugins is one of your plugins](#local-plugins-is-one-of-your-plugins).
</details>

<details><summary><b>I don't know what state things are in</b></summary>

Press **Repair installation**. It looks for anything that doesn't add up (for example after a crash or a dsh upgrade), fixes what is safe, tells you about the rest, and never deletes your work. **Recent operations** shows what ran, how long it took, and the log; **Disk usage** shows space per plugin and lets you clean up old versions with a preview first.

![Recent operations and disk usage](docs/images/history-disk.png)
</details>

<details><summary><b>Using an exact version</b></summary>

For npm plugins: `name`, `name@1.2.3` or `name@beta`. For plugins from git: a web address, `github:owner/repo` or `git@host:owner/repo`, optionally ending in `#v1.2.0` (a release), `#branch`, or `#commit`. A pinned release or commit never moves by itself.
</details>

## What the labels mean

| Label | Meaning | Do this |
|---|---|---|
| **Applied** | dsh is running your latest version | nothing |
| **Changes pending** | you have newer or uncommitted work that isn't running | **Commit**, then **Apply** |
| **Update available** | the author has a newer version | **Update** |
| **Conflict** | an update needs your decision about some files | **Finish update** or **Abort** |
| **Not applied**, with **Reapply** | dsh was upgraded; your changes are kept but not running | **Reapply**, review, **Apply** |
| **Link lost** / **Reapply required** | dsh was reinstalled and switching your version back on failed | **Reapply all** (safe to repeat) |
| **Broken** | the records and the files disagree | **Repair installation** |
| **Disabled** | it crashed dsh and was taken out so dsh could start | **Work on it**, fix, **Commit**, **Apply** |
| **Not applied** | you track it, but dsh uses the normal plugin | **Apply** when you want yours |

## You stay in control

* **Scripts need your OK.** Some plugins want to run install or build scripts with your full access. That is off by default; you choose *Allow this time* or *Always allow for this plugin*, and it asks again if the publisher changes.
  ![A plugin asking for permission: nothing has gone live yet](docs/images/permission.png)
* **Your work is never silently lost.** Unlink, Delete, rollbacks and crash recovery all keep your edits somewhere you can get them back.
* **Only a finished, checked version is ever switched on** — never a half-done edit.
* **It only talks to the sources you track** (the plugin's git or npm origin).

How this is guaranteed: [Security](docs/security.md) · [Recovery](docs/recovery.md) · [How it works](docs/architecture.md).

## Compatibility — dsh-local-plugins 0.4.0

| Where | Status |
|---|---|
| macOS (Apple silicon), Node 26 | ✅ **Supported.** Tested end to end in a browser against an isolated dsh, and in CI |
| Linux (Ubuntu), Node 26 | 🟡 Lint, all unit tests and package checks pass in CI. Not yet tried end to end against a real dsh |
| Linux, Node 22 / 24 | 🟡 Same CI results, but outside the supported range (needs Node 26 or newer) |
| Windows | ❌ Not supported — it says so and doesn't start |

Tested against **dsh 0.2.2-rc.5 (Cordis 4.1) and dsh 0.3.0-rc.4 (Cordis 4.2)**. Upgrading from version 0.1 needs nothing from you: your plugins stay exactly as they are (details in the [CHANGELOG](CHANGELOG.md)).

## Good to know

* If a plugin crashes dsh *before* this one loads, it can't repair that itself — use the `undo.mjs` command above.
* The check before going live confirms the files are complete and readable; it does not run the plugin first.
* Built-in plugins follow the version that ships with your dsh, not newer npm releases.
* It does one thing at a time; if you click while it is busy, it asks you to wait.

## For developers

[HTTP API](docs/api.md) · [Status rules](docs/state-machine.md) · [Troubleshooting](docs/troubleshooting.md) · [Performance](docs/performance.md) · [Release checklist](docs/release-checklist.md) · [Developing](docs/development.md)

Contributions are welcome, including AI-assisted ones: read [CONTRIBUTING.md](CONTRIBUTING.md) first (and [AGENTS.md](AGENTS.md) for coding agents).

## License

MIT — see [LICENSE](LICENSE).
