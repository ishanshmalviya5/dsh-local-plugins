// Keep secrets out of logs, error messages, the UI and notices.
// Applied to every line a child process prints, every operation error, and every
// URL shown to the user. Conservative on purpose: when in doubt, mask.
// Credentials in a URL. The first rule runs to the last `@` before the path, so a password
// with an `@` in it goes whole; the second takes a password with an unencoded `/`, `?` or `#`
// (`host:port` is not mistaken for `user:password`).
const URL_RULES = [
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#]+@/gi, '$1***@'],                                             // scheme://user:token@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#:@[]+:(?!\d{1,5}(?:[/?#\s'"]|$))[^\s@]*@/gi, '$1***@'],
];

const RULES = [
  ...URL_RULES,
  [/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '***'],                // GitHub tokens
  [/\bnpm_[A-Za-z0-9]{20,}/g, '***'],                                                    // npm tokens
  [/\bsk-[A-Za-z0-9_-]{20,}/g, '***'],                                                   // API keys (sk-…)
  [/\bAKIA[0-9A-Z]{16}\b/g, '***'],                                                       // AWS access key ids
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***'],                              // auth headers
  [/(_authToken|_auth|_password)(\s*=\s*)\S+/gi, '$1$2***'],                              // .npmrc
  [/\b((?:access[_-]?|auth[_-]?|api[_-]?|refresh[_-]?|secret[_-]?)?(?:token|secret|password|passwd|apikey|authorization))(["']?\s*[:=]\s*["']?)([^\s"',;&]{3,})/gi, '$1$2***'],
];

export function redact(text) {
  if (typeof text !== 'string' || !text) return text;
  return apply(RULES, text);
}

const apply = (rules, text) => rules.reduce((out, [re, sub]) => out.replace(re, sub), text);

/**
 * A copy of JSON data with URL credentials removed from every string, and nothing else
 * changed. The last gate before data leaves the manager: it also covers values an earlier
 * version stored, and fields nobody thought of.
 */
export function scrubUrls(value) {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value, (key, item) => (typeof item === 'string' ? apply(URL_RULES, item) : item)));
}

export const PLAINTEXT_SECRET_WARNING = 'The password or token in this address will be saved in plain text on disk: in the plugin registry, in the repo\'s git config and possibly in dsh\'s profile package.json. To avoid that, use an SSH address (git@host:owner/repo) or a git credential helper.';

/** True when an address carries a password or token. A bare SSH user (ssh://git@host) is not one; over https it cannot be told apart. */
export function hasUrlPassword(address) {
  if (typeof address !== 'string' || apply(URL_RULES, address) === address) return false;
  return !/^(git\+)?ssh:\/\/[^\s/?#:@]+@/i.test(address);
}

/** A URL safe to display: credentials removed. Non-URLs pass through redact(). */
export function redactUrl(url) {
  if (typeof url !== 'string') return url;
  return redact(url);
}
