import { test } from 'node:test';
import assert from 'node:assert/strict';

test('Work on it binds the newly-created dsh session before closing Settings', async () => {
  const { openManagedAgent } = await import('../client/agent-flows.js');
  const calls = [];
  const result = await openManagedAgent({
    name: 'example',
    mode: 'work',
    workBase: 'base-sha',
    host: {
      async openAgent(draft, options) {
        calls.push(['open', draft.text, options]);
        return 'session-1';
      },
      async navigateAgent(sessionId) {
        calls.push(['navigate', sessionId]);
        return true;
      },
    },
    request: async (action, body) => {
      calls.push([action, body]);
      return action === 'agentDraft' ? { path: 'repo', text: 'work draft' } : {};
    },
    close: () => calls.push(['close']),
  });

  assert.equal(result, 'session-1');
  assert.deepEqual(calls, [
    ['agentDraft', { name: 'example', mode: 'work' }],
    ['open', 'work draft', { navigate: false }],
    ['recordWorkSession', { name: 'example', sessionId: 'session-1', base: 'base-sha' }],
    ['navigate', 'session-1'],
    ['close'],
  ]);
});

test('feature reconstruction opens one Creator draft and never calls a deploy action', async () => {
  const { openFeatureAgent } = await import('../client/agent-flows.js');
  const calls = [];
  await openFeatureAgent({
    name: 'example',
    featureIds: ['feature-a', 'feature-b'],
    host: { async openAgent(draft) { calls.push(['open', draft]); return 'session-2'; } },
    wait: async (id) => calls.push(['wait', id]),
    request: async (action, body) => {
      calls.push([action, body]);
      return action === 'prepareFeatures'
        ? { opId: 99 }
        : { path: 'repo', text: 'selected feature draft' };
    },
    close: () => calls.push(['close']),
  });

  assert.deepEqual(calls, [
    ['prepareFeatures', { name: 'example' }],
    ['wait', 99],
    ['featureDraft', { name: 'example', featureIds: ['feature-a', 'feature-b'] }],
    ['open', { path: 'repo', text: 'selected feature draft' }],
    ['close'],
  ]);
  assert.ok(calls.every(([action]) => action !== 'apply'));
});

test('squash prepares upstream before requesting and opening its draft', async () => {
  const { openManagedAgent } = await import('../client/agent-flows.js');
  const calls = [];
  await openManagedAgent({
    name: 'example',
    mode: 'squash',
    host: { async openAgent() { calls.push(['open']); return 'session-3'; } },
    request: async (action) => {
      calls.push([action]);
      return action === 'prepareSquash' ? { opId: 42 } : { path: 'repo', text: 'squash' };
    },
    wait: async (id) => calls.push(['wait', id]),
  });
  assert.deepEqual(calls, [
    ['prepareSquash'],
    ['wait', 42],
    ['agentDraft'],
    ['open'],
  ]);
});

test('Work on it lets go of the session it never shows when binding it fails', async () => {
  const { openManagedAgent } = await import('../client/agent-flows.js');
  const released = [];
  await assert.rejects(openManagedAgent({
    name: 'example',
    mode: 'work',
    workBase: 'base-sha',
    host: {
      async openAgent() { return 'session-4'; },
      async navigateAgent() { assert.fail('must not show an unbound session'); },
      releaseAgent: (sessionId) => released.push(sessionId),
    },
    request: async (action) => {
      if (action === 'recordWorkSession') throw new Error('The plugin changed');
      return { path: 'repo', text: 'work draft' };
    },
  }), /The plugin changed/);
  assert.deepEqual(released, ['session-4']);
});
