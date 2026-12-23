const SECTION_ID = 'local-plugins';
const SECTION_LABEL = 'Local Plugins';

function service(ctx, name) {
  try { return ctx?.get?.(name) ?? null; } catch { return null; }
}

// A menu entry's text without the keyboard-shortcut hint dsh 0.3 renders inside it
// ("Settings⌥⌘," for Settings): trailing modifier glyphs, separators and spaces drop.
function menuLabel(element) {
  return (element?.textContent ?? '').trim().replace(/[\s⌘⌥⌃⇧⏎↩,+]+$/u, '');
}

function allButtons(document) {
  try { return [...(document?.querySelectorAll?.('button') ?? [])]; } catch { return []; }
}

export default function createHostAdapter({ ctx, document, navigationAttempts = 60, navigationDelayMs = 50 } = {}) {
  const sectionButton = () => allButtons(document).find((button) => button.textContent?.trim() === SECTION_LABEL && typeof button.click === 'function');
  const settingsControls = () => {
    if (sectionButton()) return true;
    try {
      const trigger = document?.querySelector?.('button[aria-label="Settings"][aria-haspopup="dialog"]');
      if (typeof trigger?.click === 'function') return true;
      return allButtons(document).some((button) => /account|账号/i.test(button.getAttribute?.('aria-label') ?? '')
        && typeof button.click === 'function');
    } catch {
      return false;
    }
  };
  const agentServices = () => ({
    workspaces: service(ctx, 'workspaces'),
    sessions: service(ctx, 'sessions'),
    uiWorkspace: service(ctx, 'uiWorkspace'),
    conversation: service(ctx, 'conversation'),
    presets: service(ctx, 'remote.agentPresets') ?? service(ctx, 'agentPresets') ?? (() => {
      try { return ctx?.remote?.agentPresets ?? null; } catch { return null; }
    })(),
  });
  const supportsAgentSessions = ({ workspaces, sessions, uiWorkspace, conversation, presets }) => Boolean(
    typeof workspaces?.create === 'function'
    && typeof sessions?.create === 'function'
    && typeof sessions?.scope === 'function'
    && typeof uiWorkspace?.openSession === 'function'
    && typeof conversation?.input?.for === 'function'
    && typeof presets?.select === 'function',
  );
  // A new session's draft lives in its scope, which dsh drops, draft and all, when the last
  // reference is released. So ours is released only once the open session holds its own.
  const unshown = new Map(); // sessionId -> reference, until navigateAgent shows the session
  const release = (reference) => {
    try { reference?.release?.(); } catch { /* already released */ }
  };
  const releaseAgent = (sessionId) => {
    release(unshown.get(sessionId));
    unshown.delete(sessionId);
  };
  const capabilities = {};
  Object.defineProperties(capabilities, {
    settingsNavigation: {
      enumerable: true,
      get: () => typeof service(ctx, 'settings')?.openSection === 'function' || settingsControls(),
    },
    agentSessions: {
      enumerable: true,
      get: () => supportsAgentSessions(agentServices()),
    },
  });

  async function openSettings() {
    const settings = service(ctx, 'settings');
    if (typeof settings?.openSection === 'function') {
      try {
        await settings.openSection(SECTION_ID);
        return 'native';
      } catch {
        return 'unavailable';
      }
    }

    const pause = () => new Promise((resolve) => setTimeout(resolve, navigationDelayMs));
    const pickSection = async () => {
      for (let tries = 0; tries < Math.max(1, navigationAttempts); tries++) {
        const section = sectionButton();
        if (section) { section.click(); return true; }
        await pause();
      }
      return false;
    };
    if (sectionButton()) {
      sectionButton().click();
      return 'legacy';
    }

    try {
      const trigger = document?.querySelector?.('button[aria-label="Settings"][aria-haspopup="dialog"]');
      if (trigger) {
        if (trigger.getAttribute?.('aria-expanded') !== 'true') trigger.click();
        return await pickSection() ? 'legacy' : 'unavailable';
      }
      const menu = allButtons(document).find((button) => /account|账号/i.test(button.getAttribute?.('aria-label') ?? ''));
      if (menu) {
        if (menu.getAttribute?.('aria-expanded') !== 'true') menu.click();
        let item = null;
        for (let tries = 0; tries < Math.max(1, navigationAttempts); tries++) {
          const items = document?.querySelectorAll?.('[role="menuitem"]') ?? [];
          item = [...items].find((element) => /^(settings|设置)$/i.test(menuLabel(element)));
          if (item) break;
          await pause();
        }
        if (!item) return 'unavailable';
        item.click();
        return await pickSection() ? 'legacy' : 'unavailable';
      }
    } catch { /* the legacy shell controls may have changed */ }
    return 'unavailable';
  }

  async function openAgent(draft, { navigate = true, send = false } = {}) {
    const { workspaces, sessions, uiWorkspace, conversation, presets } = agentServices();
    if (!supportsAgentSessions({ workspaces, sessions, uiWorkspace, conversation, presets }) || !draft || typeof draft.path !== 'string' || typeof draft.text !== 'string') return 'unavailable';
    const workspace = await workspaces.create({ path: draft.path });
    const sessionId = await sessions.create({ workspaceId: workspace?.workspaceId });
    try {
      const selected = await presets.select(sessionId, 'cordis');
      if (selected?.ok === false) return 'unavailable';
    } catch {
      return 'unavailable';
    }
    // `sessions.scope(id)` only answers for a scope dsh has materialized, and a session
    // created a moment ago has none yet: it returned undefined and `conversation.input.for`
    // then threw "Cannot read properties of undefined (reading 'Symbol(dsh.client.scope)')".
    // retainAgentScope materializes it.
    const reference = typeof sessions.retainAgentScope === 'function' ? sessions.retainAgentScope(sessionId) : null;
    try {
      const scope = reference?.ctx ?? sessions.scope(sessionId);
      if (scope === undefined) return 'unavailable';
      if (send) {
        const session = sessions.sessionOf?.(scope) ?? sessions.binding?.(sessionId)?.session;
        if (typeof session?.prompt !== 'function') return 'unavailable';
        const sent = await session.prompt([{ type: 'text', text: draft.text }], 'queue');
        if (!sent?.ok) throw new Error(`the prompt was not accepted: ${sent?.error?.message ?? 'unknown error'}`);
        if (navigate) uiWorkspace.openSession(sessionId);
      } else {
        const input = conversation.input.for(scope);
        if (typeof input?.setDraft !== 'function') return 'unavailable';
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
    const workspace = service(ctx, 'uiWorkspace');
    if (!sessionId || typeof workspace?.openSession !== 'function') return false;
    workspace.openSession(sessionId);
    releaseAgent(sessionId);
    return true;
  }

  return {
    capabilities,
    openSettings,
    openAgent,
    navigateAgent,
    releaseAgent,
  };
}
