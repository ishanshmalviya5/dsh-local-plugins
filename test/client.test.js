import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const clientPath = new URL('../client/client.js', import.meta.url);

test('Cordis client entrypoint registers settings and overlay slots', () => {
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

  assert.deepEqual(injections, ['settings.section', 'shell.overlay']);
  assert.equal(registrations.length, 2);
  const [settings, overlay] = registrations;
  assert.equal(settings.definition.name, 'settings.section');
  assert.equal(settings.definition.id, 'local-plugins');
  assert.equal(settings.definition.order, 45);
  assert.equal(settings.definition.label(), 'Local Plugins');
  assert.equal(overlay.definition.name, 'shell.overlay');
  assert.equal(overlay.definition.id, 'local-plugins-notifications');
  assert.equal(overlay.definition.order, 60);
  assert.equal(typeof settings.component, 'function');
  assert.equal(typeof overlay.component, 'function');

  const settingsInjection = settings.definition.inject();
  const overlayInjection = overlay.definition.inject();
  assert.equal(settingsInjection.ctx, ctx);
  assert.equal(settingsInjection.store, overlayInjection.store);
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

/**
 * The part of dsh that holds a new session's draft: it lives in the session's scope, which
 * dsh drops, draft and all, when the last reference is released. An open session holds one.
 */
function fakeDshSessions() {
  const scopes = new Map();
  const retain = (id) => {
    const record = scopes.get(id) ?? { id, refs: 0, draft: '' };
    scopes.set(id, record);
    record.refs++;
    return { ctx: record, release() { if (--record.refs === 0) scopes.delete(id); } };
  };
  const services = {
    workspaces: { async create() { return { workspaceId: 'ws-1' }; } },
    sessions: { async create() { return 'session-new'; }, scope: (id) => scopes.get(id), retainAgentScope: retain },
    uiWorkspace: { openSession: (id) => { retain(id); } },
    conversation: { input: { for: (scope) => ({ setDraft: (text) => { scope.draft = text; } }) } },
    'remote.agentPresets': { async select() { return { ok: true }; } },
  };
  const ctx = { get: (name) => services[name], remote: {} };
  return { ctx, composer: (id) => scopes.get(id)?.draft ?? '', references: (id) => scopes.get(id)?.refs ?? 0 };
}

test('the prompt is still in the composer of the session openAgent shows', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const dsh = fakeDshSessions();
  const host = createHostAdapter({ ctx: dsh.ctx, document: {} });
  const id = await host.openAgent({ path: 'repo', text: 'fix it' });
  assert.equal(dsh.composer(id), 'fix it');
  assert.equal(dsh.references(id), 1, 'only the open session holds it');
});

test('the prompt survives until a later navigateAgent shows the session', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const dsh = fakeDshSessions();
  const host = createHostAdapter({ ctx: dsh.ctx, document: {} });
  const id = await host.openAgent({ path: 'repo', text: 'work on it' }, { navigate: false });
  assert.equal(await host.navigateAgent(id), true);
  assert.equal(dsh.composer(id), 'work on it');
  assert.equal(dsh.references(id), 1, 'only the open session holds it');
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

/** Renders the shell overlay with just enough of React: state starts at its initial value and effects do not run. */
function renderOverlay(snapshot) {
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (current) => ({ current }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  };
  let descriptor;
  vm.runInNewContext(readFileSync(clientPath, 'utf8'), { window: { __ModuleLoader__: { load: (d) => { descriptor = d; } } } });
  const entry = descriptor.factory((id) => (id === 'react' ? react : { Button: 'button', Toast: 'toast', Modal: 'modal', Tag: 'tag' }));
  const slots = {};
  entry.apply({ get: () => undefined, slots: { inject: (_, register) => register(), register: (def, component) => { slots[def.name] = { def, component }; } } });

  const { def, component } = slots['shell.overlay'];
  const store = { get: () => ({ snapshot, error: null }), subscribe: () => () => {}, refresh() {} };
  const found = { text: [], buttons: [], toasts: [] };
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node === 'string') return found.text.push(node);
    if (!node) return;
    if (typeof node.type === 'function') return walk(node.type(node.props));
    if (node.type === 'button') found.buttons.push(node.props.children.join(''));
    if (node.type === 'toast') found.toasts.push(node.props.text);
    walk(node.props.children);
  })(component({ ...def.inject(), store }));
  return found;
}

const restartProblem = { id: 'restart', kind: 'restart', text: 'Restart dsh web to load your changes.', dismissed: false };
const brokenProblem = { id: 'broken:a', kind: 'broken', plugin: 'a', text: 'a is broken.', dismissed: false };

test('the Attention card lists the problems, with a restart button only when a restart is needed and none for Settings', () => {
  const both = renderOverlay({ problems: [restartProblem, brokenProblem], plugins: [] });
  assert.ok(both.text.includes(restartProblem.text) && both.text.includes(brokenProblem.text));
  assert.deepEqual(both.buttons, ['Restart dsh web', 'Dismiss']);
  assert.deepEqual(renderOverlay({ problems: [brokenProblem], plugins: [] }).buttons, ['Dismiss']);
});

test('a dismissed card stays away until one of the problems is new', () => {
  const dismissed = { ...restartProblem, dismissed: true };
  assert.deepEqual(renderOverlay({ problems: [dismissed], plugins: [] }).buttons, []);
  assert.ok(renderOverlay({ problems: [dismissed, brokenProblem], plugins: [] }).text.includes(restartProblem.text), 'and it lists all of them');
});

test('a newer release stays a short toast, not a card', () => {
  const found = renderOverlay({ problems: [], plugins: [{ name: 'a', update: { available: true, target: '2' } }] });
  assert.deepEqual(found.toasts, ['Update available for a. See Settings → Local Plugins.']);
  assert.deepEqual(found.buttons, []);
});

test('a Reapply agent is sent its prompt, and a send that is refused is recorded as failed', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const { openReapplyAgent } = await import('../client/agent-flows.js');
  const sent = [];
  const opened = [];
  let accept = true;
  const session = { async prompt(content, mode) { sent.push([content, mode]); return accept ? { ok: true } : { ok: false, error: { message: 'no model' } }; } };
  const services = {
    workspaces: { async create() { return { workspaceId: 'ws-1' }; } },
    sessions: { async create() { return 'session-r'; }, scope() { return {}; }, sessionOf() { return session; } },
    uiWorkspace: { openSession(id) { opened.push(id); } },
    conversation: { input: { for() { throw new Error('the draft is not used'); } } },
    'remote.agentPresets': { async select() { return { ok: true }; } },
  };
  const host = createHostAdapter({ ctx: { get: (name) => services[name] }, document: {} });
  const calls = [];
  const request = async (action, body) => { calls.push([action, body]); return action === 'reapplyDraft' ? { path: 'repo', text: 'Reapply my changes' } : { opId: 1 }; };
  const run = () => openReapplyAgent({ name: 'p', host, request, wait: async () => {}, navigate: false });

  assert.equal(await run(), 'session-r');
  assert.deepEqual(sent, [[[{ type: 'text', text: 'Reapply my changes' }], 'queue']]);
  assert.deepEqual(opened, [], 'an automatic start does not take over the page');
  assert.deepEqual(calls.map(([action]) => action), ['prepareReapply', 'reapplyDraft', 'reapplyStarted']);

  accept = false;
  await assert.rejects(run(), /no model/);
  assert.match(calls.at(-1)[1].error, /no model/);
  assert.equal(calls.at(-1)[0], 'reapplyFailed');
});

test('a Reapply refused because one is running does not mark the running one failed', async () => {
  const { openReapplyAgent } = await import('../client/agent-flows.js');
  const calls = [];
  const request = async (action) => { calls.push(action); return { opId: 1 }; };
  const wait = async () => { throw Object.assign(new Error('already running'), { code: 'REAPPLY_RUNNING' }); };
  await assert.rejects(openReapplyAgent({ name: 'p', host: {}, request, wait }), /already running/);
  assert.deepEqual(calls, ['prepareReapply']);
});

/** Renders the Settings section with state kept per component, so that it can be clicked and typed into. */
function renderSettings(snapshot, installed) {
  const states = new Map();
  let path = '';
  let slot = 0;
  const react = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState: (initial) => {
      const key = `${path}:${slot++}`;
      if (!states.has(key)) states.set(key, typeof initial === 'function' ? initial() : initial);
      return [states.get(key), (next) => states.set(key, typeof next === 'function' ? next(states.get(key)) : next)];
    },
    useEffect: () => {},
    useRef: (current) => ({ current }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  };
  let descriptor;
  vm.runInNewContext(readFileSync(clientPath, 'utf8'), {
    window: { __ModuleLoader__: { load: (d) => { descriptor = d; } } },
  });
  const entry = descriptor.factory((id) => (id === 'react' ? react : { Button: 'button', Toast: 'toast', Modal: 'modal', Tag: 'tag' }));
  const slots = {};
  entry.apply({ get: () => undefined, slots: { inject: (_, register) => register(), register: (def, component) => { slots[def.name] = { def, component }; } } });
  const { def, component } = slots['settings.section'];
  const store = { get: () => ({ snapshot, error: null }), subscribe: () => () => {}, refresh() {} };
  // the installed list is fetched in an effect, which does not run here: seed AddModal's state instead
  return function render() {
    const found = { text: [], nodes: [] };
    [path, slot] = ['', 0];
    (function walk(node, at) {
      if (Array.isArray(node)) return node.forEach((child, i) => walk(child, `${at}.${i}`));
      if (typeof node === 'string') return found.text.push(node);
      if (!node) return undefined;
      if (typeof node.type === 'function') {
        const [prevPath, prevSlot] = [path, slot];
        path = `${at}/${node.type.name}`;
        slot = 0;
        if (node.type.name === 'AddModal' && !states.has(`${path}:1`)) states.set(`${path}:1`, installed);
        const out = node.type(node.props);
        const childPath = path;
        [path, slot] = [prevPath, prevSlot];
        return walk(out, childPath);
      }
      found.nodes.push(node);
      walk(node.props.footer, `${at}~footer`);
      return walk(node.props.children, `${at}>`);
    })(component({ ...def.inject(), store }), 'root');
    const byTestId = (id) => found.nodes.find((n) => n.props['data-testid'] === id);
    const click = (label) => found.nodes.find((n) => n.type === 'button' && n.props.children.join('') === label).props.onClick();
    return { ...found, byTestId, click };
  };
}

test('the Add dialog warns, without showing it, before an address with a password or token is added', () => {
  const secret = 'not-a-real-token';
  const render = renderSettings(
    { env: { home: '', root: '' }, plugins: [], apiVersion: 0 },
    { profile: [{ name: 'private-plugin', version: '1.0.0', secret: true }, { name: 'plain', version: '1.0.0' }], core: [] },
  );
  const warning = () => render().byTestId('lp-add-secret');
  render().click('+ Add');

  render().byTestId('lp-pick-plain').props.onClick();
  assert.equal(warning(), undefined);
  render().byTestId('lp-pick-private-plugin').props.onClick();
  assert.match(warning().props.children.join(''), /saved in plain text on disk/);

  render().click('New from origin');
  const type = (value) => render().byTestId('lp-add-input').props.onChange({ target: { value } });
  type('git@example.invalid:o/r.git');
  assert.equal(warning(), undefined);
  type(`https://user:${secret}@example.invalid/o/r.git`);
  assert.match(warning().props.children.join(''), /SSH address .* git credential helper/);
  assert.ok(!warning().props.children.join('').includes(secret));
  assert.equal(render().nodes.find((n) => n.type === 'button' && n.props.children.join('') === 'Add locally').props.disabled, false, 'adding still works');
});
