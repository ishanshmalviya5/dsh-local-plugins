# HTTP API (v2)

All requests are `POST /local-plugins-api/<action>` with a JSON object body and `Content-Type: application/json`.
Responses are JSON. This is the contract the bundled web client uses; `apiVersion` in `state` is **2**.

```jsonc
// success
{ "ok": true,  "value": { … } }
// every error, from every route
{ "ok": false, "error": { "code": "BUSY", "message": "human readable, says what is safe and what to do", "details": { … } } }
```

## Authentication and request rules

| Rule | Behaviour |
|---|---|
| Authentication | dsh's own (cookie/token + Host/Origin fence). On dsh 0.2 every request goes through `connection.requestRejection(req)` (`401 UNAUTHORIZED` / `403 FORBIDDEN` on refusal); on dsh 0.3 the route is registered with `auth: 'required'` and dsh refuses before the handler runs. |
| Fail closed | With neither that check nor a caller admitted by dsh, **nothing is served**: `503 UNAVAILABLE`. |
| Method | `POST` only (`405 METHOD_NOT_ALLOWED`). Unknown action: `404 NOT_FOUND`. |
| Content type | Must be `application/json` (`415 UNSUPPORTED_MEDIA_TYPE`) — a cross-site `<form>` cannot send it. |
| Body | A JSON object, at most 1 MB (`400 INVALID_INPUT`, `413 BODY_TOO_LARGE`). |

## Two kinds of action

**Direct** actions answer immediately with their `value`.

**Background** actions start an operation and answer `{ "opId": <n> }`. Only one runs at a time; a second request while one runs gets `409 BUSY` (nothing was started; `details.running` says what is running). Poll `op` (or `state`) for progress. Operations are kept (last 20) and stay queryable after failure.

## Direct actions

| Action | Body | `value` |
|---|---|---|
| `state` | `{ fresh? }` (true bypasses the 20 s git-state cache) | `{ apiVersion, bootId, env, restartNeeded, problems[ { id, kind: restart\|conflict\|broken\|disabled\|reset\|reapply, plugin?, text, dismissed } ], upgrade, op, lastOp, plugins[], quarantine, settings, notices[], issues[], registryError? }`. Each plugin carries `status { id, label, primary, allowed[], invalid[] }` and `git { local, upstream, deployed, uncommitted, notApplied, … }`. A damaged registry is reported as `registryError` instead of an HTTP error. |
| `installed` | — | `{ profile[], core[] }` — plugins that could be migrated; `secret: true` marks a spec that carries a password or token. |
| `commits` | `{ name }` | `{ commits[] }` newest first (for "deploy older commit"). |
| `agentDraft` | `{ name, mode?: "work"\|"conflict"\|"crash"\|"squash" }` | `{ path, text }` — a prefilled, unsent agent prompt. |
| `recordWorkSession` | `{ name, sessionId, base? }` | Bind the newly-created dsh Work-on-it session to the current `local` commit. When the client supplies `base`, the server refuses a stale handoff. Only one Work-on-it capture may be pending per plugin; explicit `ref` deploys do not consume it. |
| `features` | `{ name }` | Private captured Work-on-it feature metadata and artifact paths for one plugin. Raw patch/session content is never inlined into the response. |
| `featureDraft` | `{ name, featureIds: string[] }` | `{ path, text }` — a Creator-mode prompt for replaying the selected immutable feature artifacts. Unknown or cross-plugin IDs are rejected. |
| `reapplyDraft` | `{ name }` | `{ path, text }` — the prompt for Reapply: your commits, captured features, the old and new dsh and the latest release. Refused when there is nothing to Reapply. |
| `claimReapply` | `{ name }` | `{ claimed }` — lets one page start the automatic Reapply of Local Plugins. |
| `reapplyStarted` | `{ name, sessionId }` | Records the agent session; its last turn decides whether the Reapply finished or failed. |
| `reapplyFailed` | `{ name, error }` | Records why no agent could be started; the Attention card shows it. |
| `op` | `{ id }` | the operation (`status`, `log`, `error`, `errorCode`, `needsTrust`, `request`, `durationMs`). |
| `history` | — | `{ operations[] }` newest first (no logs inline; `op` returns one with its log) |
| `diskUsage` | — | `{ plugins{ name: { repo, snapshots, snapshotCount, worktrees, backups, total } }, trash, total }` (measured on demand) |
| `cleanupPreview` | — | `{ executed:false, snapshots[ { kind: snapshot\|worktree, name, bytes, plugin? } ], bytes }` — what `cleanup` would remove |
| `setSettings` | `{ keepSnapshots }` | `{ keepSnapshots }` (1–20; `state.effectiveSettings` shows the value in force and whether `LPM_KEEP_SNAPSHOTS` overrides it) |
| `dismissNotice` | `{ id }` | `{ dismissed }` |
| `dismissProblems` | `{ ids }` (ids from `state.problems`) | `{ dismissed }`. Saved until the problem is solved. |
| `restart` | — | `{ restarting, port }`; `409 BUSY` while an operation runs. |

## Background actions

| Action | Body | Notes |
|---|---|---|
| `migrate` | `{ name, origin?: "auto"\|"npm"\|"git" }` | Track an installed plugin (captures hand edits). |
| `add` | `{ input }` | npm: `name`, `name@1.2.3`, `name@tag`. Git: URL, `github:u/r`, `git@host:u/r`, each optionally `#tag`, `#branch` or `#commit` (pinned). |
| `check` | `{ names? }` | Look for updates; read-only. |
| `prepareSquash` | `{ name }` | Refresh and advance only `upstream` for the latest-release squash flow; `local` and the live deployment are untouched. |
| `prepareFeatures` | `{ name }` | Refresh only `upstream` for an isolated feature replay. If `local` still lacks upstream, the normal Update-available state is preserved. |
| `prepareReapply` | `{ name }` | Commit uncommitted edits and refresh only `upstream` before a Reapply. Refused with `REAPPLY_RUNNING` while an agent has the repo. What an unfinished earlier Reapply left uncommitted is stashed, not committed. |
| `update` | `{ name, allowScripts?, alwaysAllow? }` | Merge the origin into `local` in a separate worktree. Result `merged`, `conflict` or `up-to-date`. |
| `finish` / `abort` | `{ name, … }` | Complete or discard a conflicted update. `finish` needs every conflicted file marked resolved in the update worktree (`git add` / `git rm`). |
| `apply` | `{ name, ref?, allowScripts?, alwaysAllow? }` | Deploy a commit (default: `local`). Repeating it is a no-op (`value.noop`). A normal `local` Apply also publishes pending Work-on-it feature artifacts; an explicit `ref` remains the deterministic commit path and never captures/consumes feature bindings. |
| `restore` | `{ name }` | Reinstall the original (its exact original spec). Repeating it is a no-op. |
| `commit` | `{ name, message? }` | Commit the working tree on `local`. Refused with `REAPPLY_RUNNING` while a Reapply agent has the repo. |
| `setDep` | `{ name, dep, range }` | `range: null` removes the override. |
| `applyDep` | `{ name, dep?, range?, allowScripts?, alwaysAllow? }` | Save the override (if `dep` is given), apply, then verify it is in the committed `package.json`, the deployment and the installed dependency. Result carries `verified`; the outcome is kept as `overrideCheck` in the plugin state. A failed verification is an error. |
| `trust` | `{ name, trust }` | Grant/revoke "always allow scripts". |
| `delete` | `{ name, confirmName }` | Stop tracking a plugin: its repo moves to `.trash/`. Needs the exact name typed back; refused while applied (`NOT_UNLINKED`) or mid-update. Local Plugins itself (`dsh-local-plugins`) is the exception: deleting it first returns every other plugin to stock, then removes it from dsh and moves all repos to `.trash/`. |
| `cleanup` | `{ execute? }` | Remove snapshots beyond retention and leftover trial-merge folders (preview with `cleanupPreview`). Never the running or the previous version, or a folder with conflict resolutions. |
| `repair` | — | Recover interrupted operations, sweep stale files, reconcile registry ↔ disk ↔ git. Safe to repeat. |
| `reapplyAll` | — | After a reinstall of dsh (the first start does this by itself; an upgrade instead returns every plugin to stock): re-link each Link lost plugin at its Running version; no origin check, update or commit. Returns `{ summary, notes }` (`notes`: built-in plugins left stock because the dsh version changed). The operation fails if any plugin could not be restored. |

## Plugin states and what is allowed

`TRACKED`, `APPLIED`, `CHANGES_PENDING`, `UPDATE_AVAILABLE`, `CONFLICT`, `LINK_LOST`, `REAPPLY_REQUIRED`, `BROKEN`, `DISABLED`.
An action that is not legal in the current state is refused with `409 INVALID_STATE_<STATE>` and `details { state, action, allowed[] }` — the transition table is documented in `lib/status.js`.

## Error codes

| Code | HTTP | Meaning |
|---|---|---|
| `UNAUTHORIZED`, `FORBIDDEN`, `UNAVAILABLE` | 401 / 403 / 503 | authentication |
| `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `UNSUPPORTED_MEDIA_TYPE`, `BODY_TOO_LARGE`, `INVALID_INPUT` | 404 / 405 / 415 / 413 / 400 | malformed request |
| `BUSY` | 409 | another operation is running (`details.running`) |
| `INVALID_STATE_*` | 409 | not legal in this state |
| `UNCOMMITTED_EDITS` | 409 | `apply` (without `ref`), `update`, `setDep`, `applyDep` and a `finish` that would overwrite them never commit your files; the message lists them |
| `NEEDS_PERMISSION` | 409 | scripts need your approval (`details.needsTrust[]`); retry with `allowScripts` or `alwaysAllow` |
| `PACKAGE_RENAMED`, `INCOMPATIBLE_MANIFEST`, `BAD_PACKAGE` | 409 / 409 / 400 | the package itself is unusable (nothing changed) |
| `GIT_REF_NOT_FOUND`, `GIT_TAG_DELETED`, `GIT_BRANCH_DELETED`, `ORIGIN_UNREACHABLE` | 400 / — | git origin problems (recorded on the plugin's `update.error`) |
| `NPM_PACKAGE_NOT_FOUND`, `NPM_VERSION_NOT_FOUND`, `NPM_UNREACHABLE`, `NPM_ACCESS_DENIED`, `NPM_BAD_METADATA`, `NPM_LOOKUP_FAILED` | 502 | npm problems |
| `UNSAFE_ARCHIVE` | 400 | a package tarball tried to escape its folder |
| `REGISTRY_CORRUPT`, `REGISTRY_INVALID`, `REGISTRY_TOO_NEW`, `REGISTRY_UNREADABLE` | 500 | registry problems (see `state.registryError`) |
| `COMMAND_FAILED`, `COMMAND_TIMEOUT`, `INTERNAL_ERROR` | 500 | a command failed / timed out / unexpected |

Messages follow one rule: say **what happened**, whether **the current deployment is safe**, and **what to do next**.

### Git-state cache and out-of-band edits

`state` serves the per-repo git facts (`uncommitted`, `changedVsOriginal`, `notApplied`, branch heads) from a 20 s cache (`LPM_GIT_CACHE_TTL_MS`, `0` disables). Every manager action invalidates it, and the Settings page and the visibility-change refresh send `{ fresh: true }`; only the background poll uses the cache. Edits made outside the manager (an editor or agent writing into `~/.dsh/local-plugins/<name>`) are visible after at most 20 s, or immediately with `fresh: true`. A stat-based check (`.git` / HEAD / index mtime) was considered and rejected: it cannot see edits to tracked or untracked working-tree files without scanning the tree, so it would only look like a safety net. Tests that edit a repo directly must call `state({ fresh: true })`.

Every `state` response, including a response carrying `registryError`, includes the `contract` metadata from `lib/contract.js`: API version, direct/background action names and detected server capabilities. The client treats an unknown version as read-only and degrades optional agent/navigation features instead of assuming they are available.
