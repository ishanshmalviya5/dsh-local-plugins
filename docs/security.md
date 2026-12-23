# Security model

## What this plugin can do — read this first

dsh plugins run with the user's full privileges. This plugin installs, builds and links other plugins, so it can cause
**third-party code to run on your computer**:

| Step | Code that may run | Default |
|---|---|---|
| `npm install` of a plugin's dependencies | the dependencies' `preinstall`/`install`/`postinstall`/`prepare` scripts | **blocked** (`--ignore-scripts`); asks first if any exist |
| `npm run build` for a git plugin | the plugin's own build script | **blocked**; asks first |
| Loading the deployed plugin | the plugin itself, when dsh restarts | by design: Apply is your decision |

**Reapply** sends an agent session a prompt that holds your commit subjects and captured features, without you pressing send. The agent runs with whatever permissions dsh gives its sessions, on repository content that includes upstream code. It starts when you press **Reapply**, with one exception: if you have changed Local Plugins itself, its Reapply starts after a dsh upgrade without a click, once dsh web has been restarted and a page is open. Nothing the agent commits is applied until you press **Apply**.

You can answer **Allow this time** or **Always allow for this plugin**. "Always allow" is bound to the npm publisher account
(or the git origin URL) you approved; a different publisher asks again. **Reapply all** never prompts: it only runs plugins you always allowed.

## Trust boundaries

* **The HTTP API** is reachable only through dsh's own authentication (token cookie + Host/Origin checks): called per request on dsh 0.2,
  applied by dsh to the route on dsh 0.3. If neither is there the API serves nothing. Requests must be `application/json` (closes simple cross-site form posts) and are limited to 1 MB.
* **The registry file** (`$DSH_HOME/local-plugins/registry.json`) is treated as untrusted input. On every load each entry is validated; core
  package paths must be exactly `<node_modules>/<name>` where dsh resolves the package, backups must live under `.backup`, worktrees under `.work`,
  and plugin names must be valid npm names. Entries that fail are **quarantined** (kept, never acted on).
* **Captured feature artifacts** live inside the plugin repo's `.git/lpm/features/`, not in the distributable package or registry. Directories are
  `0700` and files are `0600`; raw patches remain private and exact, session events are recursively redacted, and raw patch/session bodies are never
  returned by list/state API responses.
* **Package archives** are checked before extraction (no absolute or `..` entries) and after (no symlinks pointing outside, no devices/fifos).
* **Inputs** — package names, versions/ranges, git locations and refs — are validated; nothing starting with `-` can reach `git` or `npm` as an
  option, `--` separates positional arguments, no shell is ever used (arguments are passed as arrays), and git's `ext::` transport is not accepted.

## Filesystem

* Managed folders (`local-plugins/`, `.backup/`, `.txn/`, `logs/`) are tightened to `0700`; the registry, journal entries and logs are `0600`.
* The stable link is only ever swapped to a directory that resolves **inside** `.deployed/` (symlinks that lead outside are refused), the swap is atomic, and a real
  directory or file sitting where the link should be is never replaced.
* Deletes never follow symlinks (`rmSync`); `node_modules` links into the dsh install are removed as links only.
* **Core packages**: the original package folder is moved (not deleted) to `.backup/` before a symlink replaces it. This needs write access to the global dsh install.

## Secrets

Every line a child process prints, every operation error, every URL shown in the UI and the structured operation log go through one redaction pass
(URL credentials, GitHub/npm/`sk-` tokens, auth headers, `.npmrc` auth, `token=`/`password=` pairs). Every API response is also scrubbed of URL credentials as a whole, so a field that stored an address as typed cannot carry one out. A request whose address had to be masked is not offered for **Retry**. Operation log entries written by 0.3.0 and earlier are cleaned at start.

A password or token in a git address is still **stored**, because git needs it: in the registry (`0600`), in the plugin repo's `.git/config`, and in the profile's `package.json` when dsh installs from that address. Anything that can read those files, including an agent session working in the plugin repo, can read it. Prefer SSH or a git credential helper.
The **Add** dialog warns about this before such an address is added or migrated, and the operation log repeats it; nothing is stripped or refused. An `https://name@host` address warns too, because a token there cannot be told apart from a user name.

## Residual risks (accepted)

* Anyone who can use your dsh login can drive this API, i.e. can run builds you approved before. Protect the dsh token like a shell.
* "Allow" means *trust the code*: scripts run with your privileges. The publisher binding limits silent takeover; it cannot judge intent.
* The load check proves files parse and entries exist; it does not execute the plugin.
* A plugin that crashes dsh before this manager loads cannot be reverted automatically — use `<dsh home>/local-plugins/.undo/scripts/undo.mjs` from a terminal.
* Windows is not supported (symlinks, POSIX permissions); the plugin refuses to start there.
