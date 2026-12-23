export const API_VERSION = 2;

export const ACTIONS = Object.freeze({
  direct: Object.freeze([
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
  ]),
  background: Object.freeze([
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
  ]),
});

const DIRECT = new Set(ACTIONS.direct);
const BACKGROUND = new Set(ACTIONS.background);

export function actionKind(action) {
  if (typeof action !== 'string') return null;
  if (DIRECT.has(action)) return 'direct';
  if (BACKGROUND.has(action)) return 'background';
  return null;
}

export function contractFor(capabilities = {}) {
  return {
    apiVersion: API_VERSION,
    actions: ACTIONS,
    capabilities,
  };
}
