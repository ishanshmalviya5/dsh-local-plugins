import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const clientPath = new URL('../client/client.js', import.meta.url);

test('Cordis client entrypoint registers settings and sidebar slots', () => {
  let moduleDescriptor;
  const window = {
    __ModuleLoader__: {
      load(descriptor) {
        moduleDescriptor = descriptor;
      },
    },
  };
  vm.runInNewContext(readFileSync(clientPath, 'utf8'), { window });
  assert.equal(moduleDescriptor.id, 'dsh-local-plugins');

  const react = {};
  const ui = {};
  const entry = moduleDescriptor.factory((id) => {
    if (id === 'react') return react;
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return ui;
    throw new Error(`unexpected client dependency: ${id}`);
  });
  assert.deepEqual(Object.keys(entry).sort(), ['apply', 'inject', 'name']);
  assert.equal(entry.name, 'dsh-local-plugins');
  assert.deepEqual(Array.from(entry.inject), ['slots']);

  const injections = [];
  const registrations = [];
  const ctx = {
    slots: {
      inject(name, register) {
        injections.push(name);
        register();
      },
      register(definition, component) {
        registrations.push({ definition, component });
      },
    },
  };
  entry.apply(ctx);

  assert.deepEqual(injections, ['settings.section', 'sidebar.footer.action']);
  assert.equal(registrations.length, 2);
  const [settings, sidebar] = registrations;
  assert.equal(settings.definition.name, 'settings.section');
  assert.equal(settings.definition.id, 'local-plugins');
  assert.equal(settings.definition.order, 45);
  assert.equal(settings.definition.label(), 'Local Plugins');
  assert.equal(sidebar.definition.name, 'sidebar.footer.action');
  assert.equal(sidebar.definition.id, 'local-plugins-badge');
  assert.equal(sidebar.definition.order, 60);
  assert.equal(typeof settings.component, 'function');
  assert.equal(typeof sidebar.component, 'function');

  const settingsInjection = settings.definition.inject();
  const sidebarInjection = sidebar.definition.inject();
  assert.equal(settingsInjection.ctx, ctx);
  assert.equal(sidebarInjection.ctx, ctx);
  assert.equal(settingsInjection.store, sidebarInjection.store);
});

test('openAgent materializes a fresh session scope instead of crashing on it', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const draftText = 'squash my changes';
  const made = { rev: 0 };
  const setDraft = [];
  const opened = [];

  // A just-created session has no scope yet (dsh materializes one only on retain), so
  // `scope(id)` answers undefined until retainAgentScope is called — the real behaviour.
  const scopes = new Map();
  const sessions = {
    async create() { return 'session-new'; },
    scope(id) { return scopes.get(id)?.ctx; },
    retainAgentScope(id) {
      const record = { ctx: { sessionId: id }, released: false };
      scopes.set(id, record);
      made.rev++;
      return { ctx: record.ctx, release() { record.released = true; made.rev--; } };
    },
  };
  const services = {
    workspaces: { async create() { return { workspaceId: 'ws-1' }; } },
    sessions,
    uiWorkspace: { openSession: (id) => opened.push(id) },
    conversation: { input: { for: (scope) => {
      if (scope === undefined) throw new TypeError("Cannot read properties of undefined (reading 'Symbol(dsh.client.scope)')");
      return { setDraft: (text) => setDraft.push([scope.sessionId, text]) };
    } } },
    'remote.agentPresets': { async select() { return { ok: true }; } },
  };
  const host = createHostAdapter({ ctx: { get: (name) => services[name], remote: {} }, document: {} });

  assert.equal(host.capabilities.agentSessions, true);
  const id = await host.openAgent({ path: 'repo', text: draftText });
  assert.equal(id, 'session-new');
  assert.deepEqual(setDraft, [['session-new', draftText]], 'the draft lands in the new session');
  assert.deepEqual(opened, ['session-new'], 'and the session is shown');
  assert.equal(made.rev, 0, 'the temporary retain is released, not leaked');
});

test('openAgent reports unavailable when no scope can be resolved, and never throws', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const services = {
    workspaces: { async create() { return { workspaceId: 'ws-1' }; } },
    // create() works but no scope ever materializes and retainAgentScope is absent
    sessions: { async create() { return 'session-x'; }, scope() { return undefined; } },
    uiWorkspace: { openSession() {} },
    conversation: { input: { for() { throw new TypeError('should not be reached'); } } },
    'remote.agentPresets': { async select() { return { ok: true }; } },
  };
  const host = createHostAdapter({ ctx: { get: (name) => services[name], remote: {} }, document: {} });
  assert.equal(await host.openAgent({ path: 'repo', text: 't' }), 'unavailable');
});

/** Minimal DOM for the legacy Settings navigation: an Account menu, its menu items, then the settings sections. */
function fakeShell(settingsItemText) {
  const state = { menuOpen: false, settingsOpen: false, sectionClicked: false };
  const button = (label, text, onClick) => ({ textContent: text, getAttribute: (n) => (n === 'aria-label' ? label : n === 'aria-expanded' ? String(state.menuOpen) : null), click: onClick });
  const account = button('Account menu', 'More', () => { state.menuOpen = true; });
  const section = button(null, 'Local Plugins', () => { state.sectionClicked = true; });
  const item = (text, onClick) => ({ textContent: text, click: onClick });
  const settings = item(settingsItemText, () => { state.settingsOpen = true; });
  const document = {
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === 'button') return [account, ...(state.settingsOpen ? [section] : [])];
      if (selector === '[role="menuitem"]') return state.menuOpen ? [settings, item('Feedback'), item('Sign in')] : [];
      return [];
    },
  };
  return { document, state };
}

test('openSettings finds the Settings menu item with or without the shortcut hint dsh 0.3 renders inside it', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  for (const text of ['Settings', 'Settings⌥⌘,', ' Settings ⌘, ', '设置']) {
    const { document, state } = fakeShell(text);
    const host = createHostAdapter({ ctx: { get: () => undefined, remote: {} }, document, navigationAttempts: 3, navigationDelayMs: 1 });
    assert.equal(await host.openSettings(), 'legacy', `menu item text ${JSON.stringify(text)}`);
    assert.ok(state.settingsOpen && state.sectionClicked, 'Settings opened and the Local Plugins section was picked');
  }
  // an unrelated entry that merely starts with the word is not Settings
  const { document } = fakeShell('Settings sync');
  const host = createHostAdapter({ ctx: { get: () => undefined, remote: {} }, document, navigationAttempts: 2, navigationDelayMs: 1 });
  assert.equal(await host.openSettings(), 'unavailable');
});
