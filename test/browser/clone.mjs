// The browser suite deploys from a throwaway clone: scripts/self-deploy.sh adds a
// git worktree to the repo it runs from, and a kept (or killed) run would leave
// that registered in the developer's repo.
import { execFileSync } from 'node:child_process';

// A clone of `repo` at the commit that is checked out there, in `dest`.
export function cloneHead(repo, dest) {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const sha = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'clone', '-q', '--no-checkout', repo, dest);
  git(dest, 'checkout', '-q', '--detach', sha);
}
