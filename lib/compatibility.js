const AGENT_UNAVAILABLE = 'Agent sessions are unavailable; copy the repository path to open it manually.';
const SETTINGS_UNAVAILABLE = 'Settings navigation is unavailable; open Settings → Local Plugins manually.';

export function negotiateCompatibility(contract, clientApiVersion, capabilities = {}) {
  const serverApiVersion = contract?.apiVersion;
  const versionMatches = Number.isInteger(serverApiVersion) && serverApiVersion === clientApiVersion;
  const notices = [];

  if (!versionMatches) {
    notices.push(`Server API ${serverApiVersion ?? 'unknown'} is incompatible with this client; client expects ${clientApiVersion}. The page is read-only — reload it after updating dsh.`);
  }

  const serverAgentSessions = contract?.capabilities?.agentSessions;
  const agentSessions = capabilities.agentSessions === true && serverAgentSessions !== false;
  if (!agentSessions) notices.push(AGENT_UNAVAILABLE);
  const settingsNavigation = capabilities.settingsNavigation === true;
  if (!settingsNavigation) notices.push(SETTINGS_UNAVAILABLE);

  if (!versionMatches) return { mode: 'read-only', mutable: false, notices };
  if (!agentSessions || !settingsNavigation) return { mode: 'limited', mutable: true, notices };
  return { mode: 'full', mutable: true, notices };
}
