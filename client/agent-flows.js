import { call, waitForOperation } from './api.js';

function assertAgentOpened(sessionId) {
  if (sessionId === 'unavailable') {
    throw new Error('Agent sessions are unavailable; copy the repository path to open it manually.');
  }
  return sessionId;
}

export async function openManagedAgent({
  name,
  mode,
  workBase,
  host,
  request = call,
  wait = waitForOperation,
  close,
  afterPrepare,
}) {
  if (mode === 'work' && typeof workBase !== 'string') {
    throw new Error('The plugin Git state is not ready yet. Refresh and try Work on it again.');
  }
  if (mode === 'squash') {
    const { opId } = await request('prepareSquash', { name });
    await wait(opId);
    await afterPrepare?.();
  }
  const draft = await request('agentDraft', { name, mode });
  const sessionId = assertAgentOpened(await host.openAgent(draft, { navigate: mode !== 'work' }));
  if (mode === 'work') {
    try {
      await request('recordWorkSession', { name, sessionId, base: workBase });
      if (typeof host.navigateAgent !== 'function' || !(await host.navigateAgent(sessionId))) {
        throw new Error('The Work on it session was bound, but dsh could not navigate to it.');
      }
    } finally {
      host.releaseAgent?.(sessionId); // a no-op once navigateAgent has shown it
    }
  }
  close?.();
  return sessionId;
}

export async function openFeatureAgent({
  name,
  featureIds,
  host,
  request = call,
  wait = waitForOperation,
  close,
}) {
  const { opId } = await request('prepareFeatures', { name });
  await wait(opId);
  const draft = await request('featureDraft', { name, featureIds: [...featureIds] });
  const sessionId = assertAgentOpened(await host.openAgent(draft));
  close?.();
  return sessionId;
}

/** One click: a new agent gets the plugin's Reapply prompt, already sent. Nothing is applied. */
export async function openReapplyAgent({
  name,
  host,
  navigate = true,
  request = call,
  wait = waitForOperation,
  close,
}) {
  try {
    const { opId } = await request('prepareReapply', { name });
    await wait(opId);
    const draft = await request('reapplyDraft', { name });
    const sessionId = assertAgentOpened(await host.openAgent(draft, { send: true, navigate }));
    await request('reapplyStarted', { name, sessionId });
    close?.();
    return sessionId;
  } catch (err) {
    if (err.code !== 'REAPPLY_RUNNING') await request('reapplyFailed', { name, error: err.message }).catch(() => {});
    throw err;
  }
}
