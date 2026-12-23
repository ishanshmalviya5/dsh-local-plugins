// Plays the agent of a "Deploy features" session: runs, in the plugin repo, the
// git commands the prompt's numbered steps tell it to run, in order.
import { execFileSync } from 'node:child_process';

const SUMMARY = 'replayed features';

export function followFeatureDraft(text, repo) {
  const patches = [...text.matchAll(/^ {2}- (\S+\/patch\.diff)$/gm)].map((m) => m[1]);
  const commands = text.split('\n').filter((line) => /^\d\. /.test(line))
    .flatMap((line) => [...line.matchAll(/`(git [^`]+)`/g)].map((m) => m[1]))
    .flatMap((command) => (command.includes('<relative-patch-path>')
      ? patches.map((patch) => command.replace('<relative-patch-path>', patch))
      : [command.replace('<meaningful selected-feature summary>', SUMMARY)]));
  for (const command of commands) {
    execFileSync('sh', ['-c', command], {
      cwd: repo,
      stdio: 'pipe',
      env: { ...process.env, GIT_AUTHOR_NAME: 'agent', GIT_AUTHOR_EMAIL: 'agent@dsh.local', GIT_COMMITTER_NAME: 'agent', GIT_COMMITTER_EMAIL: 'agent@dsh.local', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false' },
    });
  }
}
