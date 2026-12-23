window.__ModuleLoader__.load({
  id: "dsh-local-plugins",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// client/index.jsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply2,
  inject: () => inject,
  name: () => name
});
module.exports = __toCommonJS(index_exports);
var import_react2 = require("react");
var import_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");

// client/host.js
var SECTION_ID = "local-plugins";
var SECTION_LABEL = "Local Plugins";
function service(ctx, name2) {
  try {
    return ctx?.get?.(name2) ?? null;
  } catch {
    return null;
  }
}
function menuLabel(element) {
  return (element?.textContent ?? "").trim().replace(/[\s⌘⌥⌃⇧⏎↩,+]+$/u, "");
}
function allButtons(document2) {
  try {
    return [...document2?.querySelectorAll?.("button") ?? []];
  } catch {
    return [];
  }
}
function createHostAdapter({ ctx, document: document2, navigationAttempts = 60, navigationDelayMs = 50 } = {}) {
  const sectionButton = () => allButtons(document2).find((button) => button.textContent?.trim() === SECTION_LABEL && typeof button.click === "function");
  const settingsControls = () => {
    if (sectionButton()) return true;
    try {
      const trigger = document2?.querySelector?.('button[aria-label="Settings"][aria-haspopup="dialog"]');
      if (typeof trigger?.click === "function") return true;
      return allButtons(document2).some((button) => /account|账号/i.test(button.getAttribute?.("aria-label") ?? "") && typeof button.click === "function");
    } catch {
      return false;
    }
  };
  const agentServices = () => ({
    workspaces: service(ctx, "workspaces"),
    sessions: service(ctx, "sessions"),
    uiWorkspace: service(ctx, "uiWorkspace"),
    conversation: service(ctx, "conversation"),
    presets: service(ctx, "remote.agentPresets") ?? service(ctx, "agentPresets") ?? (() => {
      try {
        return ctx?.remote?.agentPresets ?? null;
      } catch {
        return null;
      }
    })()
  });
  const supportsAgentSessions = ({ workspaces, sessions, uiWorkspace, conversation, presets }) => Boolean(
    typeof workspaces?.create === "function" && typeof sessions?.create === "function" && typeof sessions?.scope === "function" && typeof uiWorkspace?.openSession === "function" && typeof conversation?.input?.for === "function" && typeof presets?.select === "function"
  );
  const unshown = /* @__PURE__ */ new Map();
  const release = (reference) => {
    try {
      reference?.release?.();
    } catch {
    }
  };
  const releaseAgent = (sessionId) => {
    release(unshown.get(sessionId));
    unshown.delete(sessionId);
  };
  const capabilities = {};
  Object.defineProperties(capabilities, {
    settingsNavigation: {
      enumerable: true,
      get: () => typeof service(ctx, "settings")?.openSection === "function" || settingsControls()
    },
    agentSessions: {
      enumerable: true,
      get: () => supportsAgentSessions(agentServices())
    }
  });
  async function openSettings() {
    const settings = service(ctx, "settings");
    if (typeof settings?.openSection === "function") {
      try {
        await settings.openSection(SECTION_ID);
        return "native";
      } catch {
        return "unavailable";
      }
    }
    const pause = () => new Promise((resolve) => setTimeout(resolve, navigationDelayMs));
    const pickSection = async () => {
      for (let tries = 0; tries < Math.max(1, navigationAttempts); tries++) {
        const section = sectionButton();
        if (section) {
          section.click();
          return true;
        }
        await pause();
      }
      return false;
    };
    if (sectionButton()) {
      sectionButton().click();
      return "legacy";
    }
    try {
      const trigger = document2?.querySelector?.('button[aria-label="Settings"][aria-haspopup="dialog"]');
      if (trigger) {
        if (trigger.getAttribute?.("aria-expanded") !== "true") trigger.click();
        return await pickSection() ? "legacy" : "unavailable";
      }
      const menu = allButtons(document2).find((button) => /account|账号/i.test(button.getAttribute?.("aria-label") ?? ""));
      if (menu) {
        if (menu.getAttribute?.("aria-expanded") !== "true") menu.click();
        let item = null;
        for (let tries = 0; tries < Math.max(1, navigationAttempts); tries++) {
          const items = document2?.querySelectorAll?.('[role="menuitem"]') ?? [];
          item = [...items].find((element) => /^(settings|设置)$/i.test(menuLabel(element)));
          if (item) break;
          await pause();
        }
        if (!item) return "unavailable";
        item.click();
        return await pickSection() ? "legacy" : "unavailable";
      }
    } catch {
    }
    return "unavailable";
  }
  async function openAgent(draft, { navigate = true, send = false } = {}) {
    const { workspaces, sessions, uiWorkspace, conversation, presets } = agentServices();
    if (!supportsAgentSessions({ workspaces, sessions, uiWorkspace, conversation, presets }) || !draft || typeof draft.path !== "string" || typeof draft.text !== "string") return "unavailable";
    const workspace = await workspaces.create({ path: draft.path });
    const sessionId = await sessions.create({ workspaceId: workspace?.workspaceId });
    try {
      const selected = await presets.select(sessionId, "cordis");
      if (selected?.ok === false) return "unavailable";
    } catch {
      return "unavailable";
    }
    const reference = typeof sessions.retainAgentScope === "function" ? sessions.retainAgentScope(sessionId) : null;
    try {
      const scope = reference?.ctx ?? sessions.scope(sessionId);
      if (scope === void 0) return "unavailable";
      if (send) {
        const session = sessions.sessionOf?.(scope) ?? sessions.binding?.(sessionId)?.session;
        if (typeof session?.prompt !== "function") return "unavailable";
        const sent = await session.prompt([{ type: "text", text: draft.text }], "queue");
        if (!sent?.ok) throw new Error(`the prompt was not accepted: ${sent?.error?.message ?? "unknown error"}`);
        if (navigate) uiWorkspace.openSession(sessionId);
      } else {
        const input = conversation.input.for(scope);
        if (typeof input?.setDraft !== "function") return "unavailable";
        input.setDraft(draft.text);
        if (navigate) uiWorkspace.openSession(sessionId);
        else unshown.set(sessionId, reference);
      }
    } finally {
      if (unshown.get(sessionId) !== reference) release(reference);
    }
    return sessionId;
  }
  async function navigateAgent(sessionId) {
    const workspace = service(ctx, "uiWorkspace");
    if (!sessionId || typeof workspace?.openSession !== "function") return false;
    workspace.openSession(sessionId);
    releaseAgent(sessionId);
    return true;
  }
  return {
    capabilities,
    openSettings,
    openAgent,
    navigateAgent,
    releaseAgent
  };
}

// client/state.js
var import_react = require("react");

// client/api.js
var API = "/local-plugins-api";
async function call(action, body = {}, { timeoutMs = 15e3 } = {}) {
  const res = await fetch(`${API}/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
    signal: AbortSignal.timeout(timeoutMs)
  });
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`${action}: HTTP ${res.status}`);
  }
  if (!data.ok) {
    const e = data.error ?? {};
    throw Object.assign(new Error(typeof e === "string" ? e : e.message ?? `${action} failed`), { code: e.code, details: e.details });
  }
  return data.value;
}
async function waitForOperation(id, { timeoutMs = 12e4, pollMs = 500 } = {}) {
  const started = Date.now();
  while (true) {
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining <= 0) {
      const err = new Error(`Operation ${id} did not finish within ${Math.ceil(timeoutMs / 1e3)} seconds. It may still be running; wait for it to finish before trying again.`);
      err.code = "OP_TIMEOUT";
      throw err;
    }
    const op = await call("op", { id }, { timeoutMs: Math.max(1, Math.min(15e3, remaining)) });
    if (op?.status === "ok") return op;
    if (op?.status === "error") {
      const err = new Error(op.error || `Operation ${id} failed`);
      err.code = op.errorCode;
      err.details = { operation: op };
      throw err;
    }
    const delay = Math.min(Math.max(0, pollMs), Math.max(0, timeoutMs - (Date.now() - started)));
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

// client/state.js
function createStateStore() {
  let snapshot = null;
  let error = null;
  const listeners = /* @__PURE__ */ new Set();
  let timer = null;
  let inflight = false;
  const emit = () => {
    for (const l of listeners) l();
  };
  async function refresh({ poll = false } = {}) {
    if (inflight) return;
    inflight = true;
    try {
      snapshot = await call("state", poll ? {} : { fresh: true });
      error = null;
    } catch (err) {
      error = err.message;
    }
    inflight = false;
    emit();
    schedule();
  }
  function schedule() {
    clearTimeout(timer);
    if (!listeners.size) return;
    timer = setTimeout(tick, snapshot?.op ? 1e3 : 15e3);
  }
  function tick() {
    if (document.hidden && !snapshot?.op) {
      schedule();
      return;
    }
    refresh({ poll: true });
  }
  const onVisible = () => {
    if (!document.hidden && listeners.size) refresh();
  };
  return {
    get: () => ({ snapshot, error }),
    refresh,
    subscribe(l) {
      listeners.add(l);
      if (listeners.size === 1) {
        document.addEventListener("visibilitychange", onVisible);
        refresh();
      }
      return () => {
        listeners.delete(l);
        if (!listeners.size) {
          clearTimeout(timer);
          document.removeEventListener("visibilitychange", onVisible);
        }
      };
    }
  };
}
function useStore(store) {
  const [, force] = (0, import_react.useState)(0);
  (0, import_react.useEffect)(() => store.subscribe(() => force((n) => n + 1)), [store]);
  return store.get();
}

// client/agent-flows.js
function assertAgentOpened(sessionId) {
  if (sessionId === "unavailable") {
    throw new Error("Agent sessions are unavailable; copy the repository path to open it manually.");
  }
  return sessionId;
}
async function openManagedAgent({
  name: name2,
  mode,
  workBase,
  host,
  request = call,
  wait = waitForOperation,
  close,
  afterPrepare
}) {
  if (mode === "work" && typeof workBase !== "string") {
    throw new Error("The plugin Git state is not ready yet. Refresh and try Work on it again.");
  }
  if (mode === "squash") {
    const { opId } = await request("prepareSquash", { name: name2 });
    await wait(opId);
    await afterPrepare?.();
  }
  const draft = await request("agentDraft", { name: name2, mode });
  const sessionId = assertAgentOpened(await host.openAgent(draft, { navigate: mode !== "work" }));
  if (mode === "work") {
    try {
      await request("recordWorkSession", { name: name2, sessionId, base: workBase });
      if (typeof host.navigateAgent !== "function" || !await host.navigateAgent(sessionId)) {
        throw new Error("The Work on it session was bound, but dsh could not navigate to it.");
      }
    } finally {
      host.releaseAgent?.(sessionId);
    }
  }
  close?.();
  return sessionId;
}
async function openFeatureAgent({
  name: name2,
  featureIds,
  host,
  request = call,
  wait = waitForOperation,
  close
}) {
  const { opId } = await request("prepareFeatures", { name: name2 });
  await wait(opId);
  const draft = await request("featureDraft", { name: name2, featureIds: [...featureIds] });
  const sessionId = assertAgentOpened(await host.openAgent(draft));
  close?.();
  return sessionId;
}
async function openReapplyAgent({
  name: name2,
  host,
  navigate = true,
  request = call,
  wait = waitForOperation,
  close
}) {
  try {
    const { opId } = await request("prepareReapply", { name: name2 });
    await wait(opId);
    const draft = await request("reapplyDraft", { name: name2 });
    const sessionId = assertAgentOpened(await host.openAgent(draft, { send: true, navigate }));
    await request("reapplyStarted", { name: name2, sessionId });
    close?.();
    return sessionId;
  } catch (err) {
    if (err.code !== "REAPPLY_RUNNING") await request("reapplyFailed", { name: name2, error: err.message }).catch(() => {
    });
    throw err;
  }
}

// lib/contract.js
var API_VERSION = 2;
var ACTIONS = Object.freeze({
  direct: Object.freeze([
    "state",
    "installed",
    "dismissNotice",
    "dismissProblems",
    "diskUsage",
    "setSettings",
    "cleanupPreview",
    "history",
    "commits",
    "agentDraft",
    "recordWorkSession",
    "features",
    "featureDraft",
    "reapplyDraft",
    "claimReapply",
    "reapplyStarted",
    "reapplyFailed",
    "op",
    "restart"
  ]),
  background: Object.freeze([
    "migrate",
    "add",
    "check",
    "prepareSquash",
    "prepareFeatures",
    "prepareReapply",
    "update",
    "finish",
    "abort",
    "applyDep",
    "apply",
    "restore",
    "commit",
    "trust",
    "setDep",
    "delete",
    "cleanup",
    "repair",
    "reapplyAll"
  ])
});
var DIRECT = new Set(ACTIONS.direct);
var BACKGROUND = new Set(ACTIONS.background);

// lib/compatibility.js
var AGENT_UNAVAILABLE = "Agent sessions are unavailable; copy the repository path to open it manually.";
var SETTINGS_UNAVAILABLE = "Settings navigation is unavailable; open Settings \u2192 Local Plugins manually.";
function negotiateCompatibility(contract, clientApiVersion, capabilities = {}) {
  const serverApiVersion = contract?.apiVersion;
  const versionMatches = Number.isInteger(serverApiVersion) && serverApiVersion === clientApiVersion;
  const notices = [];
  if (!versionMatches) {
    notices.push(`Server API ${serverApiVersion ?? "unknown"} is incompatible with this client; client expects ${clientApiVersion}. The page is read-only \u2014 reload it after updating dsh.`);
  }
  const serverAgentSessions = contract?.capabilities?.agentSessions;
  const agentSessions = capabilities.agentSessions === true && serverAgentSessions !== false;
  if (!agentSessions) notices.push(AGENT_UNAVAILABLE);
  const settingsNavigation = capabilities.settingsNavigation === true;
  if (!settingsNavigation) notices.push(SETTINGS_UNAVAILABLE);
  if (!versionMatches) return { mode: "read-only", mutable: false, notices };
  if (!agentSessions || !settingsNavigation) return { mode: "limited", mutable: true, notices };
  return { mode: "full", mutable: true, notices };
}

// lib/redact.js
var URL_RULES = [
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#]+@/gi, "$1***@"],
  // scheme://user:token@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#:@[]+:(?!\d{1,5}(?:[/?#\s'"]|$))[^\s@]*@/gi, "$1***@"]
];
var RULES = [
  ...URL_RULES,
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "***"],
  // GitHub tokens
  [/\bnpm_[A-Za-z0-9]{20,}/g, "***"],
  // npm tokens
  [/\bsk-[A-Za-z0-9_-]{20,}/g, "***"],
  // API keys (sk-…)
  [/\bAKIA[0-9A-Z]{16}\b/g, "***"],
  // AWS access key ids
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 ***"],
  // auth headers
  [/(_authToken|_auth|_password)(\s*=\s*)\S+/gi, "$1$2***"],
  // .npmrc
  [/\b((?:access[_-]?|auth[_-]?|api[_-]?|refresh[_-]?|secret[_-]?)?(?:token|secret|password|passwd|apikey|authorization))(["']?\s*[:=]\s*["']?)([^\s"',;&]{3,})/gi, "$1$2***"]
];
var apply = (rules, text) => rules.reduce((out, [re, sub]) => out.replace(re, sub), text);
var PLAINTEXT_SECRET_WARNING = "The password or token in this address will be saved in plain text on disk: in the plugin registry, in the repo's git config and possibly in dsh's profile package.json. To avoid that, use an SSH address (git@host:owner/repo) or a git credential helper.";
function hasUrlPassword(address) {
  if (typeof address !== "string" || apply(URL_RULES, address) === address) return false;
  return !/^(git\+)?ssh:\/\/[^\s/?#:@]+@/i.test(address);
}

// client/index.jsx
var name = "dsh-local-plugins";
var inject = ["slots"];
var SECTION_ID2 = "local-plugins";
var SECTION_LABEL2 = "Local Plugins";
var c = {
  muted: { color: "var(--dsw-alias-label-tertiary,#8b93a1)", fontSize: 12, lineHeight: 1.5 },
  card: { border: "1px solid var(--dsw-alias-border-l2,#e5e7eb)", borderRadius: 12, padding: "12px 14px", marginTop: 10, background: "var(--dsw-alias-bg-layer-1,#fff)" },
  row: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
  // below dsh's dialogs, so it never covers one
  attention: { position: "fixed", top: 56, right: 16, zIndex: 40, width: 320, pointerEvents: "auto", border: "1px solid var(--dsw-alias-border-l2,#e5e7eb)", borderLeft: "4px solid var(--dsw-alias-state-warn-primary,#b45309)", borderRadius: 12, padding: "12px 14px", background: "var(--dsw-alias-bg-layer-1,#fff)", boxShadow: "0 6px 24px rgba(0,0,0,.14)", fontSize: 13, lineHeight: 1.5 },
  banner: (tone) => ({
    borderLeft: `4px solid ${tone === "warn" ? "var(--dsw-alias-state-warn-primary,#b45309)" : tone === "error" ? "var(--dsw-alias-state-error-primary,#dc2626)" : "var(--dsw-alias-brand-primary,#4f6ef7)"}`,
    background: "var(--dsw-alias-bg-layer-2,#f3f4f6)",
    borderRadius: 8,
    padding: "10px 12px",
    marginTop: 10,
    fontSize: 13,
    lineHeight: 1.5
  }),
  pre: { fontFamily: "ui-monospace,Menlo,monospace", fontSize: 11, lineHeight: 1.45, maxHeight: 220, overflow: "auto", whiteSpace: "pre-wrap", wordBreak: "break-all", background: "var(--dsw-alias-bg-layer-2,#f3f4f6)", borderRadius: 8, padding: 8, margin: "8px 0 0" },
  input: { font: "inherit", fontSize: 13, height: 32, padding: "0 10px", borderRadius: 8, border: "1px solid var(--dsw-alias-border-l2,#d1d5db)", background: "var(--dsw-alias-bg-layer-1,#fff)", color: "var(--dsw-alias-label-primary,inherit)", boxSizing: "border-box" },
  mono: { fontFamily: "ui-monospace,Menlo,monospace", fontSize: 12 },
  list: { maxHeight: 260, overflow: "auto", border: "1px solid var(--dsw-alias-border-l2,#e5e7eb)", borderRadius: 8, marginTop: 8 },
  listItem: (active) => ({ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 10px", cursor: "pointer", fontSize: 13, background: active ? "var(--dsw-specific-sidebar-nav-item-active,#eef2ff)" : "transparent" })
};
var STATUS_TONE = { APPLIED: "success", CHANGES_PENDING: "warning", UPDATE_AVAILABLE: "warning", CONFLICT: "danger", LINK_LOST: "warning", REAPPLY_REQUIRED: "warning", BROKEN: "danger", DISABLED: "danger", TRACKED: "neutral" };
var CRASH_KINDS = ["crash-revert", "crash-recovery", "crash-revert-failed", "registry-rebuilt"];
var short = (sha) => sha ? String(sha).slice(0, 12) : "\u2014";
function tilde(str, home) {
  if (!str || !home) return str;
  let out = String(str);
  out = out.split(home).join("~");
  out = out.replace(/file:\/\/[^/]+\/~/g, "file://~/");
  return out;
}
function useAction(store, setNotice, mutable) {
  return (0, import_react2.useCallback)(async (action, body, okText) => {
    if (!mutable) {
      setNotice({ tone: "error", text: "This page is read-only because the client and server APIs do not match. Reload after updating dsh." });
      return;
    }
    try {
      await call(action, body);
      if (okText) setNotice({ tone: "info", text: okText });
    } catch (err) {
      setNotice({ tone: "error", text: err.message });
    }
    store.refresh();
  }, [store, setNotice, mutable]);
}
var EXPECTED_API = API_VERSION;
var fmtBytes = (n) => n >= 1073741824 ? `${(n / 1073741824).toFixed(2)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(0, Math.round((n || 0) / 1024))} KB`;
var fmtDur = (ms) => ms < 1e3 ? `${Math.round(ms)} ms` : `${(ms / 1e3).toFixed(1)} s`;
var VERB = { apply: "Applying", update: "Updating", "prepare squash": "Preparing changes to squash for", "finish update": "Finishing the update of", "abort update": "Aborting the update of", "restore original": "Unlinking", commit: "Committing", "dependency override": "Saving a dependency override for", migrate: "Migrating", add: "Adding", check: "Checking for updates", "reapply all": "Reapplying", repair: "Repairing the installation", delete: "Deleting", cleanup: "Cleaning up", trust: "Changing script permission for", "startup recovery": "Checking the installation" };
var linkButton = { border: "none", background: "none", cursor: "pointer", color: "inherit", textDecoration: "underline", padding: 0, fontSize: 12 };
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
function OpPanel({ op, lastOp, run, workOn, workBusy, plugins, openModal }) {
  const [open, setOpen] = (0, import_react2.useState)(false);
  const [dismissed, setDismissed] = (0, import_react2.useState)(null);
  const [copied, setCopied] = (0, import_react2.useState)(false);
  const [, tick] = (0, import_react2.useState)(0);
  const ref = (0, import_react2.useRef)(null);
  (0, import_react2.useEffect)(() => {
    if (!op) return void 0;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [op?.id]);
  (0, import_react2.useEffect)(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  });
  const shown = op ?? lastOp;
  if (!shown || !op && dismissed === shown.id) return null;
  const running = shown.status === "running";
  const failed = shown.status === "error";
  const label = `${shown.kind}${shown.target ? ` ${shown.target}` : ""}`;
  const elapsed = running ? Date.now() - shown.startedAt : shown.durationMs ?? 0;
  const lastLine = shown.log.length ? shown.log[shown.log.length - 1] : "";
  const plugin = plugins.find((p) => p.name === shown.target);
  const exists = Boolean(plugin);
  const pathToCopy = plugin?.pending?.worktree ?? plugin?.repo ?? null;
  const pathLabel = plugin?.pending ? "Copy worktree path" : "Copy repo path";
  const canRetry = failed && shown.request && !shown.needsTrust && shown.errorCode !== "BUSY";
  const logBox = (open || running) && (0, import_react2.createElement)("pre", { ref, style: c.pre }, shown.log.slice(-200).join("\n"));
  const logButtons = [
    (0, import_react2.createElement)("button", { key: "v", style: linkButton, onClick: () => setOpen(!open) }, open ? "Hide logs" : "View logs"),
    (0, import_react2.createElement)("button", { key: "c", style: linkButton, onClick: async () => {
      setCopied(await copyText(shown.log.join("\n")));
      setTimeout(() => setCopied(false), 1500);
    } }, copied ? "Copied" : "Copy log")
  ];
  if (running) {
    return (0, import_react2.createElement)(
      "div",
      { style: c.banner("info"), "data-testid": "lp-op" },
      (0, import_react2.createElement)("div", { style: c.row }, (0, import_react2.createElement)("strong", null, `\u23F3 ${VERB[shown.kind] ?? shown.kind}${shown.target ? ` ${shown.target}` : ""}\u2026`), (0, import_react2.createElement)("span", { style: c.muted }, fmtDur(elapsed))),
      lastLine && (0, import_react2.createElement)("div", { style: { ...c.muted, marginTop: 4 } }, lastLine.slice(0, 160)),
      logBox
    );
  }
  if (!failed) {
    return (0, import_react2.createElement)(
      "div",
      { style: { ...c.muted, marginTop: 10 }, "data-testid": "lp-op" },
      `\u2714 ${label} \u2014 done in ${fmtDur(elapsed)} \xB7 `,
      logButtons[0],
      " \xB7 ",
      logButtons[1],
      " \xB7 ",
      (0, import_react2.createElement)("button", { style: linkButton, onClick: () => setDismissed(shown.id) }, "dismiss"),
      shown.result?.notes?.map((note) => (0, import_react2.createElement)("div", { key: note, style: { marginTop: 4 } }, note)),
      logBox
    );
  }
  return (0, import_react2.createElement)(
    "div",
    { style: c.banner("error"), "data-testid": "lp-op" },
    (0, import_react2.createElement)("div", { style: c.row }, (0, import_react2.createElement)("strong", null, `\u2716 ${shown.title ?? "Failed"}`), shown.target && (0, import_react2.createElement)("span", { style: c.muted }, shown.target), (0, import_react2.createElement)("button", { style: { ...linkButton, marginLeft: "auto" }, onClick: () => setDismissed(shown.id) }, "dismiss")),
    (0, import_react2.createElement)("div", { style: { marginTop: 6, whiteSpace: "pre-wrap" } }, shown.error),
    shown.advice && (0, import_react2.createElement)(
      "div",
      { style: { marginTop: 8 } },
      (0, import_react2.createElement)("div", null, (0, import_react2.createElement)("strong", null, "Is it safe? "), shown.advice.safe),
      (0, import_react2.createElement)("div", { style: { marginTop: 4 } }, (0, import_react2.createElement)("strong", null, "What now? "), shown.advice.next)
    ),
    (0, import_react2.createElement)(
      "div",
      { style: { ...c.row, marginTop: 8 } },
      shown.errorCode === "UNCOMMITTED_EDITS" && plugin && !plugin.pending && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", onClick: () => openModal({ kind: "commit", plugin }), "data-testid": "lp-op-commit" }, "Commit"),
      canRetry && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: shown.errorCode === "UNCOMMITTED_EDITS" ? "outline" : "primary", onClick: () => run(shown.request.action, shown.request.body) }, "Retry"),
      exists && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "outline", disabled: workBusy, onClick: () => workOn(shown.target, shown.request?.action === "finish" ? "conflict" : "work") }, "Work on it"),
      logButtons[0],
      logButtons[1],
      pathToCopy && (0, import_react2.createElement)("button", { style: linkButton, onClick: async () => {
        setCopied(await copyText(pathToCopy));
        setTimeout(() => setCopied(false), 1500);
      }, title: pathToCopy, "data-testid": "lp-copy-path" }, pathLabel),
      (0, import_react2.createElement)("span", { style: c.muted }, `${fmtDur(elapsed)}${shown.errorCode ? ` \xB7 ${shown.errorCode}` : ""}`)
    ),
    logBox
  );
}
function HistoryPanel({ s }) {
  const [open, setOpen] = (0, import_react2.useState)(false);
  const [rows, setRows] = (0, import_react2.useState)([]);
  const [sel, setSel] = (0, import_react2.useState)(null);
  const [full, setFull] = (0, import_react2.useState)(null);
  (0, import_react2.useEffect)(() => {
    if (!open) return;
    call("history").then((v) => setRows(v.operations)).catch(() => {
    });
  }, [open, s.lastOp?.id, s.op?.id]);
  (0, import_react2.useEffect)(() => {
    if (sel == null) {
      setFull(null);
      return;
    }
    call("op", { id: sel }).then(setFull).catch(() => setFull(null));
  }, [sel]);
  return (0, import_react2.createElement)(
    "div",
    { style: { marginTop: 10 } },
    (0, import_react2.createElement)("button", { style: linkButton, onClick: () => setOpen(!open), "data-testid": "lp-history-toggle" }, open ? "Hide recent operations" : "Recent operations"),
    open && (0, import_react2.createElement)(
      "div",
      { style: { ...c.list, maxHeight: 200 }, "data-testid": "lp-history" },
      rows.length === 0 ? (0, import_react2.createElement)("div", { style: { ...c.muted, padding: 10 } }, "Nothing has run since dsh started.") : rows.map((o) => (0, import_react2.createElement)(
        "div",
        { key: o.id, style: c.listItem(sel === o.id), onClick: () => setSel(sel === o.id ? null : o.id) },
        (0, import_react2.createElement)("span", null, `${o.status === "ok" ? "\u2714" : o.status === "error" ? "\u2716" : "\u23F3"} ${o.kind}${o.target ? ` ${o.target}` : ""}`),
        (0, import_react2.createElement)("span", { style: c.muted }, `${fmtDur(o.durationMs ?? 0)}${o.status === "error" && o.errorCode ? ` \xB7 ${o.errorCode}` : ""}`)
      ))
    ),
    open && full && (0, import_react2.createElement)("pre", { style: c.pre }, `${full.error ? `${full.error}

` : ""}${full.log.join("\n")}`)
  );
}
function DiskPanel({ busy, run, openModal, settings, mutable }) {
  const [open, setOpen] = (0, import_react2.useState)(false);
  const [keep, setKeep] = (0, import_react2.useState)(null);
  const [saved, setSaved] = (0, import_react2.useState)(null);
  const [data, setData] = (0, import_react2.useState)(null);
  const [err, setErr] = (0, import_react2.useState)(null);
  async function load() {
    setErr(null);
    try {
      setData(await call("diskUsage", {}, { timeoutMs: 6e4 }));
    } catch (e) {
      setErr(e.message);
    }
  }
  (0, import_react2.useEffect)(() => {
    if (open) load();
  }, [open]);
  return (0, import_react2.createElement)(
    "div",
    { style: { marginTop: 10 } },
    (0, import_react2.createElement)("button", { style: linkButton, onClick: () => setOpen(!open), "data-testid": "lp-disk-toggle" }, open ? "Hide disk usage" : "Disk usage"),
    open && (0, import_react2.createElement)(
      "div",
      { style: c.card, "data-testid": "lp-disk" },
      err && (0, import_react2.createElement)("div", { style: { color: "var(--dsw-alias-state-error-primary,#dc2626)" } }, `Could not measure disk usage: ${err}`),
      !data && !err && (0, import_react2.createElement)("div", { style: c.muted }, "Measuring\u2026"),
      data && (0, import_react2.createElement)(
        "div",
        null,
        Object.entries(data.plugins).map(([name2, u]) => (0, import_react2.createElement)(
          "div",
          { key: name2, style: { ...c.row, justifyContent: "space-between", fontSize: 13 } },
          (0, import_react2.createElement)("span", null, name2),
          (0, import_react2.createElement)("span", { style: c.muted }, `repo ${fmtBytes(u.repo)} \xB7 ${u.snapshotCount} snapshot(s) ${fmtBytes(u.snapshots)} \xB7 worktrees ${fmtBytes(u.worktrees)} \xB7 backups ${fmtBytes(u.backups)}`)
        )),
        (0, import_react2.createElement)(
          "div",
          { style: { ...c.row, justifyContent: "space-between", marginTop: 8, fontSize: 13 } },
          (0, import_react2.createElement)("strong", null, `Total ${fmtBytes(data.total)}`),
          (0, import_react2.createElement)("span", { style: c.muted }, `trash ${fmtBytes(data.trash)}`)
        ),
        settings && (0, import_react2.createElement)(
          "div",
          { style: { ...c.row, marginTop: 10, fontSize: 13 }, "data-testid": "lp-retention" },
          (0, import_react2.createElement)("span", null, "Keep"),
          (0, import_react2.createElement)("input", { type: "number", min: 1, max: 20, style: { ...c.input, width: 64 }, disabled: settings.keepFromEnv, value: keep ?? settings.keepSnapshots, onChange: (e) => {
            setKeep(e.target.value);
            setSaved(null);
          }, "data-testid": "lp-keep-input" }),
          (0, import_react2.createElement)("span", null, "deployments per plugin"),
          (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "outline", disabled: !mutable || settings.keepFromEnv || keep == null || Number(keep) === settings.keepSnapshots, onClick: async () => {
            try {
              await call("setSettings", { keepSnapshots: Number(keep) });
              setSaved("Saved");
            } catch (e) {
              setSaved(e.message);
            }
          } }, "Save"),
          saved && (0, import_react2.createElement)("span", { style: c.muted }, saved),
          (0, import_react2.createElement)("div", { style: { ...c.muted, width: "100%" } }, settings.keepFromEnv ? "Set by the LPM_KEEP_SNAPSHOTS environment variable, which overrides this." : "The live deployment and the one you can roll back to are always kept, whatever this says.")
        ),
        (0, import_react2.createElement)(
          "div",
          { style: { ...c.row, marginTop: 8 } },
          (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "outline", disabled: busy, onClick: () => openModal({ kind: "cleanup" }) }, "Clean up old snapshots\u2026"),
          (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", onClick: load }, "Measure again")
        )
      )
    )
  );
}
function CleanupModal({ run, onClose }) {
  const [plan, setPlan] = (0, import_react2.useState)(null);
  const [err, setErr] = (0, import_react2.useState)(null);
  (0, import_react2.useEffect)(() => {
    call("cleanupPreview", {}, { timeoutMs: 6e4 }).then(setPlan).catch((e) => setErr(e.message));
  }, []);
  const nothing = plan && plan.snapshots.length === 0;
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    {
      open: true,
      onClose,
      title: "Clean up old snapshots",
      closeLabel: "Close",
      footer: (0, import_react2.createElement)(
        "div",
        { style: c.row },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "ghost", onClick: onClose }, "Cancel"),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", disabled: !plan || nothing, onClick: () => {
          run("cleanup", { execute: true });
          onClose();
        } }, plan && !nothing ? `Remove ${plan.snapshots.length} (${fmtBytes(plan.bytes)})` : "Remove")
      )
    },
    (0, import_react2.createElement)(
      "div",
      { style: { fontSize: 13, lineHeight: 1.6 } },
      err ? `Could not prepare the preview: ${err}` : !plan ? "Working out what can be removed\u2026" : nothing ? "Nothing to clean up: every snapshot is either the running version, the previous one, or within the retention limit. Folders with conflict resolutions are always kept." : (0, import_react2.createElement)(
        "div",
        null,
        "These deployments are older than the retention limit. The running and the previous version are never removed, nor are folders with conflict resolutions. Deployments can be rebuilt from git:",
        (0, import_react2.createElement)("ul", { style: { margin: "8px 0 0 18px", padding: 0 } }, plan.snapshots.map((x) => (0, import_react2.createElement)("li", { key: `${x.kind ?? "snapshot"}-${x.name}`, style: c.mono }, `${x.kind === "worktree" ? "(leftover trial merge) " : ""}${x.name} \u2014 ${fmtBytes(x.bytes)}`)))
      )
    )
  );
}
function DeleteModal({ plugin, trashDir, run, onClose }) {
  const [typed, setTyped] = (0, import_react2.useState)("");
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    {
      open: true,
      onClose,
      title: plugin.self ? "Delete Local Plugins entirely?" : `Delete local plugin ${plugin.name}?`,
      closeLabel: "Close",
      footer: (0, import_react2.createElement)(
        "div",
        { style: c.row },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "ghost", onClick: onClose }, "Cancel"),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", disabled: typed !== plugin.name, onClick: () => {
          run("delete", { name: plugin.name, confirmName: typed });
          onClose();
        } }, "Delete")
      )
    },
    (0, import_react2.createElement)(
      "div",
      { style: { fontSize: 13, lineHeight: 1.6 } },
      plugin.self ? [
        (0, import_react2.createElement)("p", { key: "what", style: { marginTop: 0 } }, "Every other plugin goes back to stock first. Then Local Plugins is removed from dsh."),
        (0, import_react2.createElement)("p", { key: "where" }, "All your repos, with every commit and stash, are ", (0, import_react2.createElement)("strong", null, "moved to the trash folder"), " (not deleted):"),
        (0, import_react2.createElement)("div", { key: "path", style: c.mono, "data-testid": "lp-delete-trash" }, trashDir)
      ] : [
        (0, import_react2.createElement)("p", { key: "what", style: { marginTop: 0 } }, "This stops tracking the plugin. dsh is not affected (it already has the original back)."),
        (0, import_react2.createElement)("p", { key: "where" }, "Your repo, with every commit and stash, is ", (0, import_react2.createElement)("strong", null, "moved to the trash folder"), " (not deleted) and can be moved back; deployment snapshots are removed because they can be rebuilt.")
      ],
      (0, import_react2.createElement)("p", null, `Type ${plugin.name} to confirm:`),
      (0, import_react2.createElement)("input", { style: { ...c.input, width: "100%" }, value: typed, placeholder: plugin.name, onChange: (e) => setTyped(e.target.value), "data-testid": "lp-delete-input" })
    )
  );
}
function reapplyText({ status, error }) {
  if (status === "failed") return `Reapply could not run: ${error} It stays stock.`;
  if (status === "done") return "The Reapply agent has finished. Review its commit, then Apply.";
  if (status === "pending") return "Your changes are not running. Reapply has an agent rebuild them on this release.";
  return "Reapply is running in its own session. Review its commit, then Apply.";
}
function PluginCard({ p, run, busy: serverBusy, host, close, openModal, homePath, lastOp, issues, store }) {
  const stats = p.stats ?? {};
  const state = p.applied ? p.linkLost ? "Link lost" : "Applied" : "Tracked only";
  const tone = p.applied ? p.linkLost ? "warning" : "success" : "neutral";
  const st = p.status;
  const allows = (a) => !st || st.allowed.includes(a);
  const fixedSinceCrash = !p.disabled || stats.head && stats.head !== p.lastCrash?.localHead || stats.uncommitted > 0;
  const myIssues = (issues ?? []).filter((i) => i.plugin === p.name && i.severity !== "info");
  const [agentErr, setAgentErr] = (0, import_react2.useState)(null);
  const [agentBusy, setAgentBusy] = (0, import_react2.useState)(false);
  const agentLatch = (0, import_react2.useRef)(false);
  const busy = serverBusy || agentBusy;
  const trustAsk = lastOp && lastOp.status === "error" && lastOp.needsTrust && lastOp.request && lastOp.target === p.name ? lastOp : null;
  async function agent(mode) {
    if (agentLatch.current) return;
    agentLatch.current = true;
    setAgentErr(null);
    setAgentBusy(true);
    try {
      await openManagedAgent({
        name: p.name,
        mode,
        workBase: mode === "work" ? p.stats?.head : void 0,
        host,
        close,
        afterPrepare: () => store.refresh()
      });
    } catch (err) {
      setAgentErr(err.message);
    } finally {
      agentLatch.current = false;
      setAgentBusy(false);
    }
  }
  async function reapply() {
    if (agentLatch.current) return;
    agentLatch.current = true;
    setAgentErr(null);
    setAgentBusy(true);
    try {
      await openReapplyAgent({ name: p.name, host, close });
    } catch (err) {
      setAgentErr(err.message);
    } finally {
      agentLatch.current = false;
      setAgentBusy(false);
      store.refresh();
    }
  }
  return (0, import_react2.createElement)(
    "div",
    { style: c.card, "data-testid": `lp-card-${p.name}` },
    (0, import_react2.createElement)(
      "div",
      { style: c.row },
      (0, import_react2.createElement)("strong", { style: { fontSize: 14 } }, p.name),
      (0, import_react2.createElement)(import_dsh_client_ui_primitives.Tag, { tone: p.kind === "core" ? "info" : "outline" }, p.kind === "core" ? "core" : "third-party"),
      (0, import_react2.createElement)(import_dsh_client_ui_primitives.Tag, { tone: st ? STATUS_TONE[st.id] ?? tone : tone }, st ? `${st.label}${st.id === "UPDATE_AVAILABLE" && p.update?.target && p.update.target !== "upstream" ? ` ${short(p.update.target)}` : ""}` : state),
      p.trustScripts && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Tag, { tone: "warning" }, "Scripts always allowed")
    ),
    (0, import_react2.createElement)("div", { style: { ...c.muted, marginTop: 4 } }, (0, import_react2.createElement)("button", { style: { ...linkButton, float: "right" }, onClick: () => copyText(p.pending?.worktree ?? p.repo), title: p.pending?.worktree ?? p.repo, "data-testid": `lp-path-${p.name}` }, p.pending ? "Copy worktree path" : "Copy repo path"), p.source.type === "git" ? `git \xB7 ${tilde(p.source.url, homePath)}` : `npm \xB7 ${p.source.name}`),
    (0, import_react2.createElement)(
      "div",
      { style: { fontSize: 12, marginTop: 6, lineHeight: 1.6 } },
      (0, import_react2.createElement)("span", { "data-testid": "lp-changed" }, `${stats.changedVsOriginal ?? "?"} file(s) changed vs original`),
      stats.uncommitted ? (0, import_react2.createElement)("span", null, ` \xB7 ${stats.uncommitted} uncommitted`) : null,
      " \xB7 ",
      p.applied ? (0, import_react2.createElement)("span", { "data-testid": "lp-running" }, `running ${short(p.deployedSha)}${stats.notApplied ? ` \xB7 ${stats.notApplied} newer commit(s) not applied` : ""}`) : (0, import_react2.createElement)("span", null, `local ${short(stats.head)}`),
      p.update?.error ? (0, import_react2.createElement)("div", { style: { color: "var(--dsw-alias-state-error-primary,#dc2626)" } }, `update check failed: ${p.update.error}`) : null,
      p.update?.offline ? (0, import_react2.createElement)("div", { style: c.muted, "data-testid": `lp-offline-${p.name}` }, "no network \u2014 update check will retry") : null,
      p.lastError ? (0, import_react2.createElement)("div", { style: { color: "var(--dsw-alias-state-error-primary,#dc2626)" } }, `last error: ${p.lastError}`) : null
    ),
    p.pending && (0, import_react2.createElement)(
      "div",
      { style: c.banner("error"), "data-testid": "lp-conflict" },
      (0, import_react2.createElement)("div", null, (0, import_react2.createElement)("strong", null, "Update stopped on conflicts. "), p.applied ? "Your live plugin is unchanged." : "Nothing was activated; dsh runs the original."),
      (0, import_react2.createElement)("div", { style: { ...c.mono, margin: "6px 0" } }, p.pending.conflicts.map((f) => (0, import_react2.createElement)("div", { key: f }, `\u2022 ${f}`))),
      (0, import_react2.createElement)("div", { style: c.muted }, `Resolve in ${tilde(p.pending.worktree, homePath)}`),
      (0, import_react2.createElement)("div", { style: c.muted }, "Then mark every listed file: git add <file> to keep it, git rm <file> to delete it. Deleted and binary files need this too."),
      (0, import_react2.createElement)(
        "div",
        { style: { ...c.row, marginTop: 8 } },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", disabled: busy, onClick: () => run("finish", { name: p.name }) }, "Finish update"),
        (0, import_react2.createElement)(
          import_dsh_client_ui_primitives.Button,
          { size: "sm", variant: "outline", disabled: busy || !host.capabilities.agentSessions, onClick: () => agent("conflict") },
          "Fix with agent"
        ),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => openModal({ kind: "confirm", title: `Abort the update of ${p.name}?`, body: "The merge attempt is thrown away. Your local branch and the live plugin stay as they are.", action: () => run("abort", { name: p.name }) }) }, "Abort")
      )
    ),
    p.disabled && (0, import_react2.createElement)(
      "div",
      { style: c.banner("error"), "data-testid": "lp-disabled" },
      (0, import_react2.createElement)("strong", null, "Disabled \u2014 it crashed dsh. "),
      'It was taken out of dsh so dsh can start. Your repo and commits are untouched. Use "Work on it" to fix it with an agent, commit the fix, then Apply becomes available.'
    ),
    myIssues.length > 0 && (0, import_react2.createElement)(
      "div",
      { style: c.banner(myIssues.some((i) => i.severity === "error") ? "error" : "warn"), "data-testid": "lp-issues" },
      (0, import_react2.createElement)("div", null, myIssues.map((i) => (0, import_react2.createElement)("div", { key: i.code }, `\u2022 ${i.message}`))),
      (0, import_react2.createElement)("div", { style: { marginTop: 6 } }, (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "outline", disabled: busy, onClick: () => run("repair", {}) }, "Repair installation"))
    ),
    p.reapply && (0, import_react2.createElement)(
      "div",
      { style: c.banner(p.reapply.status === "failed" ? "error" : "info"), "data-testid": "lp-reapply" },
      reapplyText(p.reapply)
    ),
    p.workSession && (0, import_react2.createElement)(
      "div",
      { style: c.banner("info"), "data-testid": "lp-work-session" },
      (0, import_react2.createElement)("strong", null, "A Work on it capture is pending. "),
      `Session ${p.workSession.sessionId} started at ${short(p.workSession.base)}. Additional Work sessions opened from the same base will share this feature record; after committing, click Apply to save it.`
    ),
    trustAsk && (0, import_react2.createElement)(
      "div",
      { style: c.banner("error"), "data-testid": "lp-trust" },
      (0, import_react2.createElement)("div", null, (0, import_react2.createElement)("strong", null, "Permission needed. "), `${p.name} wants to run scripts on your computer, with your full access:`),
      (0, import_react2.createElement)("ul", { style: { margin: "6px 0 6px 18px", padding: 0, fontSize: 12 } }, trustAsk.needsTrust.map((r) => (0, import_react2.createElement)("li", { key: r }, r))),
      (0, import_react2.createElement)("div", { style: c.muted }, "Only continue if you trust this plugin and its publisher. Nothing has gone live yet."),
      (0, import_react2.createElement)(
        "div",
        { style: { ...c.row, marginTop: 8 } },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", disabled: busy, onClick: () => run(trustAsk.request.action, { ...trustAsk.request.body, allowScripts: true }) }, "Allow this time"),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "outline", disabled: busy, onClick: () => run(trustAsk.request.action, { ...trustAsk.request.body, alwaysAllow: true }) }, "Always allow for this plugin")
      )
    ),
    (0, import_react2.createElement)(
      "div",
      { style: { ...c.row, marginTop: 10 } },
      p.reapply && !p.pending && !p.disabled && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: ["pending", "failed"].includes(p.reapply.status) ? "primary" : "ghost", disabled: busy || p.reapply.busy || !host.capabilities.agentSessions, onClick: reapply, title: "Open an agent that rebuilds your changes on the latest release, and send it the prompt" }, p.reapply.busy ? "Reapply running" : "Reapply"),
      allows("apply") && fixedSinceCrash && !p.untouched && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: st?.primary === "apply" || !st ? "primary" : "outline", disabled: busy || Boolean(p.pending), onClick: () => p.kind === "core" && !p.applied ? openModal({ kind: "confirm", title: `Replace the built-in ${p.name}?`, body: 'This changes a package inside your dsh installation: the original folder is moved to a backup and replaced by a link to your version. "Unlink" puts the original back, and if dsh crashes after this the original is restored automatically. Continue?', action: () => run("apply", { name: p.name }) }) : run("apply", { name: p.name }) }, p.applied ? "Apply latest commit" : "Apply"),
      p.update?.available && allows("update") && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: st?.primary === "update" ? "primary" : "outline", disabled: busy, onClick: () => run("update", { name: p.name }) }, "Update"),
      p.applied && !p.self && allows("restore") && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "outline", disabled: busy, onClick: () => openModal({ kind: "confirm", title: `Unlink ${p.name} and restore the original?`, body: `${p.kind === "core" ? "dsh goes back to the built-in package that shipped with it." : "dsh reinstalls the original version spec it had before (for example ^1.0.0)."} Your local repo stays tracked${p.pending ? ", and so does the unfinished update with your conflict resolutions: finish or abort it, then click Apply to switch back." : " \u2014 click Apply to switch back."}`, action: () => run("restore", { name: p.name }) }) }, "Unlink (restore original)"),
      allows("delete") && (p.self || !p.applied) && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => openModal({ kind: "delete", plugin: p }), "data-testid": `lp-delete-${p.name}` }, p.self ? "Delete Local Plugins\u2026" : "Delete\u2026"),
      allows("commit") && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => openModal({ kind: "commit", plugin: p }) }, "Commit"),
      allows("rollback") && !p.disabled && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: st?.primary === "rollback" ? "outline" : "ghost", disabled: busy, onClick: () => openModal({ kind: "rollback", plugin: p }) }, "Deploy exact commit\u2026"),
      allows("work") && !p.pending && !p.disabled && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, {
        size: "sm",
        variant: "ghost",
        disabled: busy || !host.capabilities.agentSessions,
        onClick: () => openModal({ kind: "features", plugin: p })
      }, "Deploy features\u2026"),
      allows("setDep") && !p.disabled && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => openModal({ kind: "deps", plugin: p }) }, "Dependency overrides"),
      p.trustScripts && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => run("trust", { name: p.name, trust: false }) }, "Revoke script permission"),
      (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: p.disabled ? "primary" : "ghost", disabled: busy || !host.capabilities.agentSessions, onClick: () => agent(p.disabled ? "crash" : "work") }, "Work on it"),
      allows("work") && !p.pending && !p.disabled && (stats.changedVsOriginal ?? 0) > 0 && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, {
        size: "sm",
        variant: "ghost",
        "data-testid": `lp-squash-${p.name}`,
        disabled: busy || !host.capabilities.agentSessions,
        title: "Open an agent (Creator mode) that squashes all your changes into one commit on top of the original release, so the next update merges cleanly. Your old history is kept on a backup branch.",
        onClick: () => agent("squash")
      }, "Squash my changes")
    ),
    agentErr && (0, import_react2.createElement)("div", { style: { ...c.muted, color: "var(--dsw-alias-state-error-primary,#dc2626)", marginTop: 6 } }, `Could not open agent session: ${agentErr}`)
  );
}
function AddModal({ onClose, run }) {
  const [tab, setTab] = (0, import_react2.useState)("migrate");
  const [installed, setInstalled] = (0, import_react2.useState)(null);
  const [filter, setFilter] = (0, import_react2.useState)("");
  const [picked, setPicked] = (0, import_react2.useState)(null);
  const [origin, setOrigin] = (0, import_react2.useState)("auto");
  const [input, setInput] = (0, import_react2.useState)("");
  (0, import_react2.useEffect)(() => {
    call("installed").then(setInstalled, (e) => setInstalled({ error: e.message }));
  }, []);
  const items = (0, import_react2.useMemo)(() => {
    if (!installed || installed.error) return [];
    const all = [
      ...installed.profile.map((x) => ({ name: x.name, kind: "third-party", detail: x.version ?? x.spec, secret: x.secret })),
      ...installed.core.map((n) => ({ name: n, kind: "core", detail: "built-in" }))
    ];
    const f = filter.trim().toLowerCase();
    return f ? all.filter((x) => x.name.toLowerCase().includes(f)) : all;
  }, [installed, filter]);
  const secret = tab === "migrate" ? picked?.secret : hasUrlPassword(input.trim());
  const footer = tab === "migrate" ? (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", disabled: !picked, onClick: () => {
    run("migrate", { name: picked.name, origin });
    onClose();
  } }, "Migrate to local") : (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", disabled: !input.trim(), onClick: () => {
    run("add", { input });
    onClose();
  } }, "Add locally");
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    { open: true, onClose, title: "Add a local plugin", closeLabel: "Close", footer },
    (0, import_react2.createElement)(
      "div",
      { style: { ...c.row, marginBottom: 10 } },
      (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: tab === "migrate" ? "primary" : "outline", onClick: () => setTab("migrate") }, "Migrate installed"),
      (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: tab === "new" ? "primary" : "outline", onClick: () => setTab("new") }, "New from origin")
    ),
    tab === "migrate" ? (0, import_react2.createElement)(
      "div",
      null,
      (0, import_react2.createElement)("div", { style: c.muted }, "Copies an installed plugin into its own git repo. Nothing changes in dsh until you click Apply."),
      (0, import_react2.createElement)("input", { style: { ...c.input, width: "100%", marginTop: 8 }, placeholder: "Filter\u2026", value: filter, onChange: (e) => setFilter(e.target.value), "data-testid": "lp-add-filter" }),
      installed?.error ? (0, import_react2.createElement)("div", { style: c.banner("error") }, installed.error) : null,
      (0, import_react2.createElement)("div", { style: c.list }, !installed ? (0, import_react2.createElement)("div", { style: { ...c.muted, padding: 10 } }, "Loading\u2026") : items.map((x) => (0, import_react2.createElement)(
        "div",
        { key: x.name, style: c.listItem(picked?.name === x.name), onClick: () => setPicked(x), "data-testid": `lp-pick-${x.name}` },
        (0, import_react2.createElement)("span", null, x.name),
        (0, import_react2.createElement)("span", { style: c.muted }, `${x.kind} \xB7 ${x.detail}`)
      ))),
      picked?.kind === "third-party" && (0, import_react2.createElement)(
        "div",
        { style: { ...c.row, marginTop: 10, fontSize: 13 } },
        "Origin:",
        ["auto", "git", "npm"].map((o) => (0, import_react2.createElement)(
          "label",
          { key: o, style: { display: "inline-flex", gap: 4, alignItems: "center" } },
          (0, import_react2.createElement)("input", { type: "radio", name: "lp-origin", checked: origin === o, onChange: () => setOrigin(o) }),
          o === "auto" ? "auto (git if reachable)" : o
        ))
      )
    ) : (0, import_react2.createElement)(
      "div",
      null,
      (0, import_react2.createElement)("div", { style: c.muted }, "An npm package name (e.g. dsh-foo, @scope/pkg) or a git URL (https://github.com/user/repo). It is set up locally but not applied."),
      (0, import_react2.createElement)("input", { style: { ...c.input, width: "100%", marginTop: 8 }, placeholder: "npm name or git URL", value: input, onChange: (e) => setInput(e.target.value), "data-testid": "lp-add-input" })
    ),
    secret && (0, import_react2.createElement)("div", { style: c.banner("warn"), role: "alert", "data-testid": "lp-add-secret" }, PLAINTEXT_SECRET_WARNING)
  );
}
function CommitModal({ plugin, onClose, run }) {
  const [msg, setMsg] = (0, import_react2.useState)("");
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    {
      open: true,
      onClose,
      title: `Commit ${plugin.name}`,
      closeLabel: "Close",
      footer: (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", onClick: () => {
        run("commit", { name: plugin.name, message: msg });
        onClose();
      } }, "Commit")
    },
    (0, import_react2.createElement)("div", { style: c.muted }, `${plugin.stats?.uncommitted ?? 0} uncommitted file(s). Committing does not deploy \u2014 click Apply for that.`),
    (0, import_react2.createElement)("input", { style: { ...c.input, width: "100%", marginTop: 8 }, placeholder: "Message (optional)", value: msg, onChange: (e) => setMsg(e.target.value) })
  );
}
function RollbackModal({ plugin, onClose, run }) {
  const [commits, setCommits] = (0, import_react2.useState)(null);
  const [picked, setPicked] = (0, import_react2.useState)(null);
  (0, import_react2.useEffect)(() => {
    call("commits", { name: plugin.name }).then((r) => setCommits(r.commits), (e) => setCommits({ error: e.message }));
  }, [plugin.name]);
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    {
      open: true,
      onClose,
      title: `Deploy an exact commit of ${plugin.name}`,
      closeLabel: "Close",
      footer: (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", disabled: !picked, onClick: () => {
        run("apply", { name: plugin.name, ref: picked });
        onClose();
      } }, "Deploy this commit")
    },
    (0, import_react2.createElement)("div", { style: c.muted }, "dsh runs exactly the commit you pick (restart to load it)."),
    (0, import_react2.createElement)("div", { style: c.list }, !commits ? (0, import_react2.createElement)("div", { style: { ...c.muted, padding: 10 } }, "Loading\u2026") : commits.error ? (0, import_react2.createElement)("div", { style: { padding: 10 } }, commits.error) : commits.map((x) => (0, import_react2.createElement)(
      "div",
      { key: x.sha, style: c.listItem(picked === x.sha), onClick: () => setPicked(x.sha) },
      (0, import_react2.createElement)("span", null, (0, import_react2.createElement)("span", { style: c.mono }, short(x.sha)), " ", x.subject, x.sha === plugin.deployedSha ? " (running)" : ""),
      (0, import_react2.createElement)("span", { style: c.muted }, new Date(x.date).toLocaleString())
    )))
  );
}
function FeaturesModal({ plugin, host, close, onClose }) {
  const [features, setFeatures] = (0, import_react2.useState)(null);
  const [error, setError] = (0, import_react2.useState)(null);
  const [selected, setSelected] = (0, import_react2.useState)([]);
  const [busy, setBusy] = (0, import_react2.useState)(false);
  const busyLatch = (0, import_react2.useRef)(false);
  (0, import_react2.useEffect)(() => {
    let active = true;
    call("features", { name: plugin.name }).then(
      ({ features: value }) => {
        if (active) setFeatures(value);
      },
      (err) => {
        if (active) setError(err.message);
      }
    );
    return () => {
      active = false;
    };
  }, [plugin.name]);
  const toggle = (id) => setSelected((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  async function openSelected() {
    if (busyLatch.current || !selected.length) return;
    busyLatch.current = true;
    setBusy(true);
    setError(null);
    try {
      await openFeatureAgent({
        name: plugin.name,
        featureIds: selected,
        host,
        close
      });
      onClose();
    } catch (err) {
      setError(err.message);
      busyLatch.current = false;
      setBusy(false);
    }
  }
  const canSelect = Array.isArray(features) && features.length > 0 && !error;
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    {
      open: true,
      onClose: busy ? () => {
      } : onClose,
      title: `Deploy features of ${plugin.name}`,
      closeLabel: "Close feature deployment",
      footer: (0, import_react2.createElement)(
        "div",
        { style: c.row },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: onClose }, "Cancel"),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, {
          size: "sm",
          variant: "primary",
          disabled: busy || !selected.length || !canSelect,
          onClick: openSelected,
          "aria-label": "Open selected features in Creator mode"
        }, busy ? "Opening agent\u2026" : "Open in Creator mode")
      )
    },
    (0, import_react2.createElement)("div", { style: c.muted }, "Choose captured feature work to reconstruct in a new Creator-mode agent (cordis)."),
    (0, import_react2.createElement)(
      "div",
      { style: { ...c.banner("info"), marginTop: 10 }, role: "note", "data-testid": "lp-feature-no-deploy" },
      (0, import_react2.createElement)("strong", null, "This does not deploy anything. "),
      "The agent prepares and commits a reconstruction; inspect it, then use Apply yourself."
    ),
    error && (0, import_react2.createElement)("div", { style: { ...c.banner("error"), marginTop: 10 }, role: "alert" }, `Could not continue with feature deployment: ${error}`),
    !error && features === null && (0, import_react2.createElement)("div", { style: { ...c.muted, padding: 10 }, role: "status", "aria-live": "polite" }, "Loading feature metadata\u2026"),
    !error && Array.isArray(features) && features.length === 0 && (0, import_react2.createElement)("div", { style: { ...c.muted, padding: 10 }, role: "status" }, "No captured features yet. Use Work on it, then apply that session\u2019s commit to capture its feature."),
    canSelect && (0, import_react2.createElement)(
      "div",
      { style: c.list, marginTop: 10 },
      features.map((feature) => {
        const id = `lp-feature-${feature.id}`;
        const label = `Select feature ${feature.name ?? feature.id.slice(0, 12)} from ${feature.createdAt}`;
        return (0, import_react2.createElement)(
          "label",
          { key: feature.id, htmlFor: id, style: { ...c.listItem(selected.includes(feature.id)), cursor: busy ? "default" : "pointer", alignItems: "flex-start" } },
          (0, import_react2.createElement)("input", {
            id,
            type: "checkbox",
            checked: selected.includes(feature.id),
            disabled: busy,
            onChange: () => toggle(feature.id),
            "aria-label": label
          }),
          (0, import_react2.createElement)(
            "span",
            { style: { minWidth: 0 } },
            (0, import_react2.createElement)("div", { style: { fontWeight: 600 } }, feature.name ?? short(feature.commit)),
            (0, import_react2.createElement)("div", { style: c.muted, marginTop: 2 }, feature.description ?? "Saved Work on it session"),
            feature.behaviorChanges?.length > 0 && (0, import_react2.createElement)("div", { style: { ...c.muted, marginTop: 2 } }, feature.behaviorChanges[0]),
            (0, import_react2.createElement)(
              "div",
              { style: { ...c.muted, marginTop: 4 } },
              (0, import_react2.createElement)("span", { style: c.mono }, short(feature.commit)),
              ` \xB7 ${feature.touchedFiles?.length ?? 0} file(s) \xB7 ${feature.sessionIds?.length ?? 1} session(s) \xB7 ${new Date(feature.createdAt).toLocaleString()}`
            )
          )
        );
      })
    )
  );
}
function DepsModal({ plugin, onClose, run }) {
  const [dep, setDep] = (0, import_react2.useState)("");
  const [range, setRange] = (0, import_react2.useState)("latest");
  const entries = Object.entries(plugin.depOverrides ?? {});
  const check = plugin.overrideCheck;
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    {
      open: true,
      onClose,
      title: `Dependency overrides \u2014 ${plugin.name}`,
      closeLabel: "Close",
      footer: (0, import_react2.createElement)(
        "div",
        { style: c.row },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "ghost", disabled: !dep.trim(), onClick: () => {
          run("setDep", { name: plugin.name, dep: dep.trim(), range: range.trim() || "latest" });
          onClose();
        } }, "Save override"),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", disabled: !dep.trim() && !entries.length, onClick: () => {
          run("applyDep", { name: plugin.name, dep: dep.trim() || void 0, range: range.trim() || "latest" });
          onClose();
        } }, "Apply override")
      )
    },
    (0, import_react2.createElement)("div", { style: c.muted }, "Changes the dependency range in the plugin's package.json as a commit. It takes effect on Apply (or use Apply override to apply and verify it now)" + (plugin.kind === "core" ? " (the dependency is installed into the dsh install)." : " (installed into the snapshot).")),
    check ? (0, import_react2.createElement)("div", { style: { ...c.row, marginTop: 8, fontSize: 13 } }, check.ok ? `\u2714 Verified: latest overrides applied (${String(check.sha).slice(0, 12)}, ${new Date(check.at).toLocaleString()})` : `\u2716 Not verified: ${(check.results ?? []).filter((r) => !r.ok).map((r) => `${r.dep}: ${r.problem}`).join("; ")}`) : null,
    entries.length ? (0, import_react2.createElement)("div", { style: { marginTop: 8 } }, entries.map(([d, r]) => (0, import_react2.createElement)(
      "div",
      { key: d, style: { ...c.row, fontSize: 13 } },
      (0, import_react2.createElement)("span", { style: c.mono }, `${d} \u2192 ${r}`),
      (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", onClick: () => {
        run("setDep", { name: plugin.name, dep: d, range: null });
        onClose();
      } }, "Remove")
    ))) : null,
    (0, import_react2.createElement)(
      "div",
      { style: { ...c.row, marginTop: 10 } },
      (0, import_react2.createElement)("input", { style: { ...c.input, flex: 2 }, placeholder: "dependency, e.g. @earendil-works/pi-ai", value: dep, onChange: (e) => setDep(e.target.value) }),
      (0, import_react2.createElement)("input", { style: { ...c.input, flex: 1 }, placeholder: "range", value: range, onChange: (e) => setRange(e.target.value) })
    )
  );
}
function ConfirmModal({ title, body, action, onClose }) {
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    {
      open: true,
      onClose,
      title,
      closeLabel: "Close",
      footer: (0, import_react2.createElement)(
        "div",
        { style: c.row },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "ghost", onClick: onClose }, "Cancel"),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", onClick: () => {
          action();
          onClose();
        } }, "Continue")
      )
    },
    (0, import_react2.createElement)("div", { style: { fontSize: 13, lineHeight: 1.6 } }, body)
  );
}
function useRestart(bootId, onError) {
  const [restarting, setRestarting] = (0, import_react2.useState)(false);
  async function restart() {
    setRestarting(true);
    try {
      await call("restart");
      const started = Date.now();
      const poll = async () => {
        try {
          const next = await call("state", {}, { timeoutMs: 3e3 });
          if (next.bootId && next.bootId !== bootId) {
            location.reload();
            return;
          }
        } catch {
        }
        if (Date.now() - started > 12e4) {
          setRestarting(false);
          onError("dsh web did not come back within 2 minutes \u2014 check the restart log in $DSH_HOME/logs.");
          return;
        }
        setTimeout(poll, 1e3);
      };
      setTimeout(poll, 1e3);
    } catch (err) {
      setRestarting(false);
      onError(err.message);
    }
  }
  return [restarting, restart];
}
function LocalPluginsSection({ store, host, close }) {
  const { snapshot: s, error } = useStore(store);
  const [notice, setNotice] = (0, import_react2.useState)(null);
  const [modal, setModal] = (0, import_react2.useState)(null);
  const [restarting, restart] = useRestart(s?.bootId, (text) => setNotice({ tone: "error", text }));
  const [workBusy, setWorkBusy] = (0, import_react2.useState)(false);
  const workLatch = (0, import_react2.useRef)(false);
  const compatibility = negotiateCompatibility(s?.contract, EXPECTED_API, host.capabilities);
  const run = useAction(store, setNotice, compatibility.mutable);
  const busy = Boolean(s?.op) || !compatibility.mutable;
  async function workOn(name2, mode = "work") {
    if (workLatch.current) return;
    workLatch.current = true;
    setWorkBusy(true);
    try {
      const plugin = s.plugins.find((item) => item.name === name2);
      await openManagedAgent({ name: name2, mode, host, close, workBase: mode === "work" ? plugin?.stats?.head : void 0 });
    } catch (err) {
      setNotice({ tone: "error", text: `Could not open an agent session: ${err.message}` });
    } finally {
      workLatch.current = false;
      setWorkBusy(false);
    }
  }
  const homePath = s?.env?.home ?? "";
  if (!s) return (0, import_react2.createElement)("div", { style: c.muted }, error ? `Could not load: ${error}` : "Loading\u2026");
  const modalEl = !modal ? null : modal.kind === "add" ? (0, import_react2.createElement)(AddModal, { onClose: () => setModal(null), run }) : modal.kind === "commit" ? (0, import_react2.createElement)(CommitModal, { plugin: modal.plugin, onClose: () => setModal(null), run }) : modal.kind === "rollback" ? (0, import_react2.createElement)(RollbackModal, { plugin: modal.plugin, onClose: () => setModal(null), run }) : modal.kind === "features" ? (0, import_react2.createElement)(FeaturesModal, { plugin: modal.plugin, host, close, onClose: () => setModal(null) }) : modal.kind === "deps" ? (0, import_react2.createElement)(DepsModal, { plugin: modal.plugin, onClose: () => setModal(null), run }) : modal.kind === "delete" ? (0, import_react2.createElement)(DeleteModal, { plugin: modal.plugin, trashDir: s.env.trashDir, onClose: () => setModal(null), run }) : modal.kind === "cleanup" ? (0, import_react2.createElement)(CleanupModal, { onClose: () => setModal(null), run }) : (0, import_react2.createElement)(ConfirmModal, { ...modal, onClose: () => setModal(null) });
  return (0, import_react2.createElement)(
    "div",
    { "data-testid": "lp-section", style: { maxWidth: 720 } },
    s.apiVersion !== EXPECTED_API && (0, import_react2.createElement)(
      "div",
      { style: c.banner("error"), "data-testid": "lp-version" },
      (0, import_react2.createElement)("strong", null, "This page is out of date. "),
      `It speaks API ${EXPECTED_API} but the server speaks ${s.apiVersion ?? "an older version"}. Reload the page.`,
      (0, import_react2.createElement)("div", { style: { marginTop: 8 } }, (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", onClick: () => location.reload() }, "Reload"))
    ),
    compatibility.mode !== "full" && s.apiVersion === EXPECTED_API && (0, import_react2.createElement)(
      "div",
      { style: c.banner("warn"), "data-testid": "lp-compatibility" },
      compatibility.notices.map((text) => (0, import_react2.createElement)("div", { key: text }, text))
    ),
    (0, import_react2.createElement)(
      "div",
      { style: { ...c.row, justifyContent: "space-between" } },
      (0, import_react2.createElement)(
        "div",
        null,
        (0, import_react2.createElement)("div", { style: { fontSize: 16, fontWeight: 500 } }, "Local Plugins"),
        (0, import_react2.createElement)("div", { style: c.muted }, `Edited plugins kept as git repos in ${tilde(s.env.root, homePath)}. dsh only runs committed code \u2014 Apply deploys a commit.`)
      ),
      (0, import_react2.createElement)(
        "div",
        { style: c.row },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", disabled: busy, onClick: () => run("repair", {}), title: "Finish or roll back interrupted operations and make the registry match what is on disk" }, "Repair installation"),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "outline", disabled: busy, onClick: () => run("check", {}) }, "Check now"),
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", disabled: busy, onClick: () => setModal({ kind: "add" }) }, "+ Add")
      )
    ),
    s.upgrade && (0, import_react2.createElement)(
      "div",
      { style: c.banner("warn"), "data-testid": "lp-upgrade" },
      (0, import_react2.createElement)("strong", null, s.upgrade.from && s.upgrade.to && s.upgrade.from !== s.upgrade.to ? `dsh upgraded ${s.upgrade.from} \u2192 ${s.upgrade.to}. ` : "dsh was reinstalled. "),
      `${s.upgrade.lost} applied plugin link(s) were reset to the original. Reapply all switches each one back to the version that was running; it does not look for updates. A built-in plugin stays stock if the dsh version changed.`,
      (0, import_react2.createElement)("div", { style: { marginTop: 8 } }, (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", disabled: busy, onClick: () => run("reapplyAll", {}) }, "Reapply all"))
    ),
    s.restartNeeded && (0, import_react2.createElement)(
      "div",
      { style: c.banner("info"), "data-testid": "lp-restart" },
      (0, import_react2.createElement)("strong", null, "Restart needed. "),
      "Changes load when dsh web restarts (open chats reconnect).",
      (0, import_react2.createElement)("div", { style: { marginTop: 8 } }, (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", disabled: busy || restarting, onClick: restart }, restarting ? "Restarting\u2026" : "Restart dsh web"))
    ),
    notice && (0, import_react2.createElement)(
      "div",
      { style: c.banner(notice.tone === "error" ? "error" : "info") },
      notice.text,
      " ",
      (0, import_react2.createElement)("button", { style: { border: "none", background: "none", cursor: "pointer", fontSize: 12, color: "inherit" }, onClick: () => setNotice(null) }, "\u2715")
    ),
    s.registryError && (0, import_react2.createElement)(
      "div",
      { style: c.banner("error"), "data-testid": "lp-registry-error" },
      (0, import_react2.createElement)("strong", null, "The plugin registry cannot be read. "),
      s.registryError.message,
      s.registryError.code !== "REGISTRY_TOO_NEW" && (0, import_react2.createElement)("div", { style: { marginTop: 8 } }, (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", disabled: busy, onClick: () => run("repair", {}) }, "Repair installation"))
    ),
    (s.notices ?? []).map((n) => (0, import_react2.createElement)(
      "div",
      { key: n.id, style: c.banner(n.kind === "info" ? "info" : n.kind === "crash-recovery" ? "warn" : "error"), "data-testid": "lp-notice" },
      (0, import_react2.createElement)("div", null, (0, import_react2.createElement)("strong", null, n.title)),
      (0, import_react2.createElement)("div", { style: { marginTop: 4, fontSize: 12, lineHeight: 1.5 } }, n.message),
      (0, import_react2.createElement)(
        "div",
        { style: { ...c.row, marginTop: 6 } },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "outline", disabled: !compatibility.mutable, onClick: async () => {
          await call("dismissNotice", { id: n.id }).catch(() => {
          });
          store.refresh();
        } }, "Dismiss")
      )
    )),
    (0, import_react2.createElement)(OpPanel, { op: s.op, lastOp: s.lastOp, run, workOn, workBusy, plugins: s.plugins, openModal: setModal }),
    (0, import_react2.createElement)(HistoryPanel, { s }),
    (0, import_react2.createElement)(DiskPanel, { busy, run, openModal: setModal, settings: s.effectiveSettings, mutable: compatibility.mutable }),
    Object.keys(s.quarantine ?? {}).length > 0 && (0, import_react2.createElement)(
      "div",
      { style: c.banner("warn"), "data-testid": "lp-quarantine" },
      (0, import_react2.createElement)("strong", null, "Some registry entries were set aside (kept, not used): "),
      Object.entries(s.quarantine).map(([n, q]) => (0, import_react2.createElement)("div", { key: n, style: { marginTop: 4 } }, `\u2022 ${n} \u2014 ${q.problems.join("; ")}`)),
      (0, import_react2.createElement)("div", { style: c.muted }, 'Nothing was deleted. "Repair installation" rebuilds missing entries from your repos.')
    ),
    s.plugins.length === 0 ? (0, import_react2.createElement)("div", { style: { ...c.card, ...c.muted } }, 'No local plugins yet. Use "+ Add" to migrate an installed plugin or set one up from its origin.') : s.plugins.map((p) => (0, import_react2.createElement)(PluginCard, { key: p.name, p, run, busy, host, close, openModal: setModal, homePath, lastOp: s.lastOp, issues: s.issues, store })),
    modalEl
  );
}
function NoticePopup({ store, host, notice, onDone, mutable }) {
  const [busy, setBusy] = (0, import_react2.useState)(false);
  const [error, setError] = (0, import_react2.useState)(null);
  async function dismiss() {
    setBusy(true);
    if (mutable) await call("dismissNotice", { id: notice.id }).catch(() => {
    });
    store.refresh();
    onDone();
  }
  async function work() {
    setBusy(true);
    setError(null);
    try {
      await openManagedAgent({ name: notice.plugin, mode: "crash", host });
      await dismiss();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }
  return (0, import_react2.createElement)(
    import_dsh_client_ui_primitives.Modal,
    {
      open: true,
      onClose: dismiss,
      title: notice.title,
      closeLabel: "Close",
      footer: (0, import_react2.createElement)(
        "div",
        { style: c.row },
        (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "ghost", disabled: busy, onClick: dismiss }, "OK"),
        notice.plugin && ["crash-revert", "crash-recovery"].includes(notice.kind) && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { variant: "primary", disabled: busy || !host.capabilities.agentSessions, onClick: work }, "Work on it")
      )
    },
    (0, import_react2.createElement)("div", { style: { fontSize: 13, lineHeight: 1.6 }, "data-testid": "lp-popup" }, notice.message),
    error && (0, import_react2.createElement)("div", { style: { ...c.banner("error"), marginTop: 10 }, role: "alert" }, `Could not open an agent session: ${error}`)
  );
}
function AttentionCard({ store, snapshot, mutable }) {
  const [error, setError] = (0, import_react2.useState)(null);
  const [restarting, restart] = useRestart(snapshot?.bootId, setError);
  const problems = snapshot?.problems ?? [];
  if (!problems.some((p) => !p.dismissed)) return null;
  async function dismiss() {
    try {
      await call("dismissProblems", { ids: problems.map((p) => p.id) });
      store.refresh();
    } catch (err) {
      setError(err.message);
    }
  }
  return (0, import_react2.createElement)(
    "div",
    { role: "region", "aria-label": "Needs your attention", "data-testid": "lp-attention", style: c.attention },
    (0, import_react2.createElement)("strong", null, "Needs your attention"),
    (0, import_react2.createElement)("ul", { style: { margin: "6px 0 0", paddingLeft: 18 } }, problems.map((p) => (0, import_react2.createElement)("li", { key: p.id }, p.text))),
    error && (0, import_react2.createElement)("div", { style: c.banner("error"), role: "alert" }, error),
    (0, import_react2.createElement)(
      "div",
      { style: { ...c.row, marginTop: 10, justifyContent: "flex-end" } },
      problems.some((p) => p.kind === "restart") && (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "primary", disabled: !mutable || restarting || Boolean(snapshot.op), onClick: restart }, restarting ? "Restarting\u2026" : "Restart dsh web"),
      (0, import_react2.createElement)(import_dsh_client_ui_primitives.Button, { size: "sm", variant: "ghost", disabled: !mutable, onClick: dismiss }, "Dismiss")
    )
  );
}
function useAutoReapply({ store, host, snapshot, mutable }) {
  const latch = (0, import_react2.useRef)(false);
  (0, import_react2.useEffect)(() => {
    const due = snapshot?.plugins?.find((p) => p.reapply?.auto && ["pending", "starting"].includes(p.reapply.status));
    if (!due || snapshot.restartNeeded || snapshot.op || !mutable || latch.current) return;
    latch.current = true;
    (async () => {
      try {
        const { claimed } = await call("claimReapply", { name: due.name });
        if (!claimed) {
          latch.current = false;
          return;
        }
        await openReapplyAgent({ name: due.name, host, navigate: false });
      } catch {
      }
      latch.current = false;
      store.refresh();
    })();
  }, [store, host, snapshot, mutable]);
}
function Notifications({ store, host }) {
  const { snapshot } = useStore(store);
  const { mutable } = negotiateCompatibility(snapshot?.contract, EXPECTED_API, host.capabilities);
  const [seen, setSeen] = (0, import_react2.useState)(() => /* @__PURE__ */ new Set());
  const markSeen = (...ids) => setSeen((x) => /* @__PURE__ */ new Set([...x, ...ids]));
  const popup = (snapshot?.notices ?? []).find((n) => CRASH_KINDS.includes(n.kind) && !seen.has(n.id));
  const card = (0, import_react2.createElement)(AttentionCard, { key: "attention", store, snapshot, mutable });
  useAutoReapply({ store, host, snapshot, mutable });
  if (popup) return [card, (0, import_react2.createElement)(NoticePopup, { key: popup.id, store, host, notice: popup, mutable, onDone: () => markSeen(popup.id) })];
  const updates = (snapshot?.plugins ?? []).filter((p) => p.update?.available).map((p) => ({ name: p.name, id: `${p.name}@${p.update.target}` })).filter((u) => !seen.has(u.id));
  if (!updates.length) return card;
  const what = updates.length === 1 ? `Update available for ${updates[0].name}` : `Updates available for ${updates.map((u) => u.name).join(", ")}`;
  return [card, (0, import_react2.createElement)(import_dsh_client_ui_primitives.Toast, { key: updates.map((u) => u.id).join(), text: `${what}. See Settings \u2192 Local Plugins.`, holdMs: 8e3, onDone: () => markSeen(...updates.map((u) => u.id)) })];
}
function apply2(ctx) {
  const store = createStateStore();
  const host = createHostAdapter({ ctx, document: typeof document === "undefined" ? void 0 : document });
  ctx.slots.inject("settings.section", () => ctx.slots.register(
    {
      name: "settings.section",
      id: SECTION_ID2,
      order: 45,
      label: () => SECTION_LABEL2,
      inject: () => ({ store, host, ctx })
    },
    LocalPluginsSection
  ));
  ctx.slots.inject("shell.overlay", () => ctx.slots.register(
    {
      name: "shell.overlay",
      id: "local-plugins-notifications",
      order: 60,
      inject: () => ({ store, host })
    },
    Notifications
  ));
}

    return module.exports;
  }
});
