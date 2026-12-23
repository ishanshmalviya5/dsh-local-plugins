// What the Reapply specs share: a change of mine running on a git fixture plugin.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, op } from './next-start.mjs';
import { addFromOrigin, commit } from './settings.mjs';

export const repo = (name) => join(process.env.DSH_BROWSER_HOME, 'local-plugins', name);

export async function applyChange(page, settings, name) {
  await addFromOrigin(page, settings, name);
  writeFileSync(join(repo(name), 'mine.txt'), 'my change\n');
  await commit(page, settings.getByTestId(`lp-card-${name}`), name);
  await op(page, 'apply', { name, allowScripts: true });
}

export const draft = (page, name) => api(page, 'reapplyDraft', { name });
