import { test } from 'node:test';
import assert from 'node:assert/strict';

test('action contract classifies the complete HTTP surface', async () => {
  const { ACTIONS, API_VERSION, actionKind, contractFor } = await import('../lib/contract.js');

  assert.equal(API_VERSION, 2);
  assert.deepEqual(ACTIONS, {
    direct: [
      'state',
      'installed',
      'dismissNotice',
      'dismissProblems',
      'diskUsage',
      'setSettings',
      'cleanupPreview',
      'history',
      'commits',
      'agentDraft',
      'recordWorkSession',
      'features',
      'featureDraft',
      'reapplyDraft',
      'claimReapply',
      'reapplyStarted',
      'reapplyFailed',
      'op',
      'restart',
    ],
    background: [
      'migrate',
      'add',
      'check',
      'prepareSquash',
      'prepareFeatures',
      'prepareReapply',
      'update',
      'finish',
      'abort',
      'applyDep',
      'apply',
      'restore',
      'commit',
      'trust',
      'setDep',
      'delete',
      'cleanup',
      'repair',
      'reapplyAll',
    ],
  });

  for (const action of ACTIONS.direct) assert.equal(actionKind(action), 'direct', action);
  for (const action of ACTIONS.background) assert.equal(actionKind(action), 'background', action);
  assert.equal(actionKind('unknown'), null);
  assert.equal(actionKind('toString'), null);

  const capabilities = { settingsNavigation: true, agentSessions: true };
  assert.deepEqual(contractFor(capabilities), {
    apiVersion: API_VERSION,
    actions: ACTIONS,
    capabilities,
  });
});

test('host adapter prefers native settings navigation', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  let openedSection;
  let legacyClicks = 0;
  const section = {
    textContent: 'Local Plugins',
    click() { legacyClicks += 1; },
  };
  const host = createHostAdapter({
    ctx: {
      get(name) {
        if (name === 'settings') return {
          openSection(id) { openedSection = id; },
        };
        throw new Error(`unexpected service: ${name}`);
      },
    },
    document: {
      querySelectorAll(selector) {
        assert.equal(selector, 'button');
        return [section];
      },
    },
  });

  assert.ok(host.capabilities && typeof host.capabilities === 'object');
  assert.equal(await host.openSettings(), 'native');
  assert.equal(openedSection, 'local-plugins');
  assert.equal(legacyClicks, 0);
});

test('host adapter falls back to clicking the legacy settings section', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  let clicks = 0;
  const host = createHostAdapter({
    ctx: {
      get(name) {
        if (name === 'settings') return null;
        throw new Error(`unexpected service: ${name}`);
      },
    },
    document: {
      querySelectorAll(selector) {
        assert.equal(selector, 'button');
        return [{
          textContent: ' Local Plugins ',
          click() { clicks += 1; },
        }];
      },
    },
  });

  assert.equal(await host.openSettings(), 'legacy');
  assert.equal(clicks, 1);
});

test('host adapter awaits legacy navigation and reports timeout', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  let clicks = 0;
  const trigger = {
    textContent: '',
    getAttribute(name) { return name === 'aria-label' ? 'Settings' : 'false'; },
    click() { clicks += 1; },
  };
  const host = createHostAdapter({
    ctx: { get: () => null },
    document: {
      querySelector(selector) {
        return selector === 'button[aria-label="Settings"][aria-haspopup="dialog"]' ? trigger : null;
      },
      querySelectorAll(selector) {
        return selector === 'button' ? [trigger] : [];
      },
    },
    navigationAttempts: 1,
    navigationDelayMs: 0,
  });

  assert.equal(await host.openSettings(), 'unavailable');
  assert.equal(clicks, 1);
});

test('host adapter opens an agent workspace and leaves a draft unsent', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const calls = [];
  const draft = { path: 'plugins/example', text: 'fix the plugin safely' };
  const host = createHostAdapter({
    ctx: {
      get(name) {
        const services = {
          workspaces: {
            async create(options) {
              calls.push(['workspace', options]);
              return { workspaceId: 'workspace-1' };
            },
          },
          sessions: {
            async create(options) {
              calls.push(['session', options]);
              return 'session-1';
            },
            scope(id) {
              return `scope:${id}`;
            },
          },
          uiWorkspace: {
            openSession(id) { calls.push(['open', id]); },
          },
          conversation: {
            input: {
              for(scope) {
                calls.push(['scope', scope]);
                return {
                  setDraft(text) { calls.push(['draft', text]); },
                  send() { calls.push(['send']); },
                };
              },
            },
          },
          'remote.agentPresets': {
            async select(sessionId, preset) {
              calls.push(['preset', sessionId, preset]);
              return { ok: true };
            },
          },
        };
        if (name in services) return services[name];
        throw new Error(`unexpected service: ${name}`);
      },
      remote: {
        agentPresets: {
          async select(sessionId, preset) {
            calls.push(['preset', sessionId, preset]);
            return { ok: true };
          },
        },
      },
    },
    document: {},
  });

  await host.openAgent(draft);

  assert.deepEqual(calls, [
    ['workspace', { path: draft.path }],
    ['session', { workspaceId: 'workspace-1' }],
    ['preset', 'session-1', 'cordis'],
    ['scope', 'scope:session-1'],
    ['draft', draft.text],
    ['open', 'session-1'],
  ]);
});

test('host adapter requires the cordis preset and sets the draft before navigation', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const calls = [];
  const host = createHostAdapter({
    ctx: {
      get(name) {
        const services = {
          workspaces: { async create() { return { workspaceId: 'workspace-1' }; } },
          sessions: {
            async create() { return 'session-1'; },
            scope(id) { return id; },
          },
          uiWorkspace: { openSession(id) { calls.push(['open', id]); } },
          conversation: {
            input: {
              for() { return { setDraft(text) { calls.push(['draft', text]); } }; },
            },
          },
          'remote.agentPresets': {
            async select(_id, preset) {
              calls.push(['preset', preset]);
              return { ok: false, error: 'refused' };
            },
          },
        };
        return services[name] ?? null;
      },
    },
    document: {},
  });

  assert.equal(await host.openAgent({ path: 'repo', text: 'creator work' }), 'unavailable');
  assert.deepEqual(calls, [['preset', 'cordis']]);
});

test('host adapter can bind and fill an agent session before navigating to it', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const calls = [];
  const host = createHostAdapter({
    ctx: {
      get(name) {
        const services = {
          workspaces: { async create() { return { workspaceId: 'workspace-1' }; } },
          sessions: {
            async create() { return 'session-deferred'; },
            scope(id) { return id; },
          },
          uiWorkspace: { openSession(id) { calls.push(['open', id]); } },
          conversation: {
            input: { for() { return { setDraft(text) { calls.push(['draft', text]); } }; } },
          },
          'remote.agentPresets': { async select() { return { ok: true }; } },
        };
        return services[name] ?? null;
      },
    },
    document: {},
  });

  const sessionId = await host.openAgent({ path: 'repo', text: 'deferred draft' }, { navigate: false });
  assert.equal(sessionId, 'session-deferred');
  assert.deepEqual(calls, [['draft', 'deferred draft']]);
  assert.equal(await host.navigateAgent(sessionId), true);
  assert.deepEqual(calls, [['draft', 'deferred draft'], ['open', 'session-deferred']]);
});

test('host adapter reports unavailable when agent services are missing', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const host = createHostAdapter({
    ctx: {
      get() { return null; },
    },
    document: {},
  });

  assert.equal(await host.openAgent({ path: 'plugins/example', text: 'hello' }), 'unavailable');
});

test('host adapter reports changed-shell navigation as an explicit limitation', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const host = createHostAdapter({
    ctx: { get: () => null },
    document: { querySelectorAll: () => [] },
  });

  assert.equal(host.capabilities.settingsNavigation, false);
  assert.equal(await host.openSettings(), 'unavailable');
  const { negotiateCompatibility } = await import('../lib/compatibility.js');
  const result = negotiateCompatibility({
    apiVersion: 2,
    capabilities: { agentSessions: true },
  }, 2, host.capabilities);
  assert.equal(result.mutable, true);
  assert.match(result.notices.join(' '), /settings.*manually/i);
});

test('host adapter observes optional services that become available later', async () => {
  const { default: createHostAdapter } = await import('../client/host.js');
  const calls = [];
  let ready = false;
  const services = {
    settings: {
      async openSection(id) { calls.push(['settings', id]); },
    },
    workspaces: {
      async create({ path }) { calls.push(['workspace', path]); return { workspaceId: 'ws-late' }; },
    },
    sessions: {
      async create() { return 'session-late'; },
      scope(id) { return id; },
    },
    uiWorkspace: {
      openSession(id) { calls.push(['open', id]); },
    },
    conversation: {
      input: {
        for() {
          return { setDraft(text) { calls.push(['draft', text]); } };
        },
      },
    },
    'remote.agentPresets': {
      async select() { return { ok: true }; },
    },
  };
  const host = createHostAdapter({
    ctx: {
      get(name) { return ready ? services[name] ?? null : null; },
    },
    document: {},
  });

  assert.equal(host.capabilities.agentSessions, false);
  ready = true;
  assert.equal(host.capabilities.agentSessions, true);
  assert.equal(await host.openSettings(), 'native');
  assert.equal(await host.openAgent({ path: 'late/path', text: 'late draft' }), 'session-late');
  assert.deepEqual(calls, [
    ['settings', 'local-plugins'],
    ['workspace', 'late/path'],
    ['draft', 'late draft'],
    ['open', 'session-late'],
  ]);
});

test('compatibility negotiation permits only read-only use across a version mismatch', async () => {
  const { negotiateCompatibility } = await import('../lib/compatibility.js');
  const contract = {
    apiVersion: 2,
    actions: {
      direct: ['state', 'history'],
      background: ['apply'],
    },
    capabilities: {
      route: true,
      auth: true,
      agentSessions: false,
      nativeSettingsNavigation: false,
    },
  };

  assert.deepEqual(negotiateCompatibility(contract, contract.apiVersion, {
    settingsNavigation: true,
    agentSessions: false,
  }), {
    mode: 'limited',
    mutable: true,
    notices: ['Agent sessions are unavailable; copy the repository path to open it manually.'],
  });

  const mismatch = negotiateCompatibility(contract, 1, {
    settingsNavigation: true,
    agentSessions: false,
  });
  assert.equal(mismatch.mode, 'read-only');
  assert.equal(mismatch.mutable, false);
  assert.match(mismatch.notices.join(' '), /server API 2.*client expects 1/i);
});
