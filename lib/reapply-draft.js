// The prompt that has an agent rebuild my changes on the stock latest release after a dsh upgrade.
import { relative, sep } from 'node:path';
import { inert, RULES, UNTRUSTED } from './agent-drafts.js';
import { redactUrl } from './redact.js';

const MAX_COMMITS = 200;
const MAX_FEATURES = 40;

/** `commits` are `<sha> <subject>` lines of `upstream..local`, oldest first. */
export function createReapplyDraft({ env, plugin, commits, features }) {
  const repo = env.repoDir(plugin.name);
  const origin = inert(plugin.source.type === 'git' ? `git ${redactUrl(plugin.source.url)}` : `npm ${plugin.source.name}`);
  const { from, to, sha } = plugin.reapply;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  const backup = `lpm-backup/pre-reapply-${stamp}`;
  const older = commits.length - MAX_COMMITS;
  const rel = (file) => relative(repo, file).split(sep).join('/');
  const listed = features.slice(0, MAX_FEATURES).flatMap((feature, i) => [
    `Feature ${i + 1}: ${inert(feature.name, 160)}`,
    `- Why: ${inert(feature.description, 500)}`,
    `- Behaviour: ${feature.behaviorChanges.slice(0, 4).map((line) => inert(line, 200)).join('; ') || '(see the summary)'}`,
    `- Commits: ${feature.base.slice(0, 12)}..${feature.commit.slice(0, 12)}; summary: ${rel(feature.artifacts.summary)}; patch: ${rel(feature.artifacts.patch)}`,
  ]);
  return {
    path: repo,
    text: [
      `Reapply my changes to the local dsh plugin \`${inert(plugin.name)}\` (${plugin.kind}, origin: ${origin}).`,
      from && to && from !== to ? `dsh changed ${from} → ${to}, and this plugin was returned to stock.` : `This plugin was returned to stock. dsh is ${to ?? 'unknown'}.`,
      env.dsh?.root ? `The dsh now installed is at ${env.dsh.root}: read it to see what changed, never write there.` : '',
      `Its latest release is ${inert(plugin.upstreamVersion ?? 'unknown', 60)} (branch \`upstream\`). Repo: ${repo} — my changes are on branch \`local\`${sha ? `, last running at ${sha.slice(0, 12)}` : ''}.`,
      '',
      `My commits (${commits.length}, oldest first). Consider every one, hand edits included:`,
      older > 0 ? `- ${older} older: \`git log --reverse upstream..local\`` : '',
      ...commits.slice(-MAX_COMMITS).map((line) => `- ${inert(line, 120)}`),
      '',
      features.length ? `Captured Work on it features (why the changes were made)${features.length > MAX_FEATURES ? `, newest ${MAX_FEATURES} of ${features.length}` : ''}:` : 'No Work on it features were captured: take the intent from the commits.',
      ...listed,
      '',
      'Task: rebuild what my changes do on the latest release and the new dsh. Adapt to them; do not blindly copy the old patches. Read diffs and large files in parts.',
      '1. `git branch --show-current` must be `local` and `git status --porcelain` empty; otherwise stop and tell me. If a merge is unfinished from an earlier try, `git merge --abort` first.',
      `2. \`git branch ${backup} local\`, and keep it. \`git merge-base upstream ${backup}\` is BASE; study \`git diff --stat BASE ${backup}\` and each commit with \`git show <sha>\`.`,
      '3. Start from the stock release, keeping my history: `git merge --no-commit --no-ff -s ours upstream` (it may answer "Already up to date"), then `git read-tree -u --reset upstream`. This is the one allowed replacement of the working tree.',
      '4. Make my changes again on top, run the plugin\'s own tests or checks, then `git add -A` and commit once, saying what was carried over and what was dropped and why.',
      '5. `git merge-base --is-ancestor upstream local` must succeed and `git status --porcelain` must be empty. Do not deploy: I review your commit and click Apply in Settings → Local Plugins.',
      RULES,
      UNTRUSTED,
      '',
    ].filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n'),
  };
}
