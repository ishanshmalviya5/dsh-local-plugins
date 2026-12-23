// The current problems the Attention card lists. An id names one occurrence, so a
// dismissed problem that is solved and comes back counts as new.

export function currentProblems({ restartNeeded, plugins }) {
  const found = restartNeeded ? [{ id: 'restart', kind: 'restart', text: 'Restart dsh web to load your changes.' }] : [];
  for (const p of plugins) {
    const add = (kind, since, text) => found.push({ id: [kind, p.name, since].filter(Boolean).join(':'), kind, plugin: p.name, text });
    if (p.reapply?.status === 'failed') add('reapply', p.reapply.at, `${p.name}: Reapply could not run, so it stays stock. ${p.reapply.error ?? ''} Press Reapply in Local Plugins to try again.`);
    if (p.status.id === 'CONFLICT') add('conflict', p.pending.startedAt, `${p.name}: an update is stopped on merge conflicts.`);
    else if (p.status.id === 'BROKEN') add('broken', null, `${p.name} is broken: its files and records disagree.`);
    else if (p.needsReset && p.lastError) add('reset', null, `${p.name} could not be returned to stock. It is tried again when dsh web starts.`);
    else if (p.status.id === 'DISABLED') add('disabled', p.lastCrash?.at, `${p.name} is disabled: it crashed dsh.`);
  }
  return found;
}
