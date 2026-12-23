// dsh-local-plugins host entry: mounts the API route and runs the boot checks
// (dsh upgrade / lost links, then a quiet update check in the background).
import { join } from 'node:path';
import { assertSupportedPlatform } from './platform.js';
import { createEnv } from './env.js';
import { createManager } from './actions.js';
import { PACKAGE_DIR } from './self.js';
import { createOps } from './ops.js';
import { API, createHandler } from './routes.js';
import { HEALTH_MS } from './health.js';

export const name = 'dsh-local-plugins';
// `connection` (dsh 0.2's request check) is optional: dsh 0.3+ authenticates routes itself.
export const inject = ['webServer'];

export function apply(ctx, config = {}) {
  const logger = ctx.logger?.(name) ?? console;
  try { assertSupportedPlatform(); } catch (err) { logger.error('%s', err.message); return; } // dsh keeps running; this plugin stays inert
  const env = createEnv(config);
  const mgr = createManager(env, {
    selfDir: PACKAGE_DIR,
    readSession(sessionId) {
      const query = ctx.get('sessionQuery');
      if (typeof query?.readSession !== 'function') throw new Error('feature session capture is unavailable');
      return query.readSession(sessionId);
    },
  });
  const ops = createOps({ logFile: join(env.root, 'logs', 'operations.jsonl') });
  let healthTimer;

  // Recovery runs first, inside the single-flight queue, so no user click can race it.
  ops.start('startup recovery', null, async (log) => {
    const result = await mgr.startup(log);
    if (result.upgrade) logger.warn('dsh changed %s -> %s; %d applied plugin link(s) lost — use Reapply all', result.upgrade.from, result.upgrade.to, result.upgrade.lost);
    for (const r of result.recovered) logger.warn('recovered interrupted %s of %s: %s', r.op, r.plugin, r.message);
    // surviving the health window ends the probation of freshly applied code
    if (result.health.watching.length) {
      const t = setTimeout(() => { try { mgr.healthy(result.health.watching); } catch (err) { logger.warn('health mark failed: %s', err.message); } }, HEALTH_MS());
      t.unref?.();
      healthTimer = t;
    }
    for (const r of result.health.reverted) logger.warn('%s crashed dsh; %s', r.plugin, r.mode);
    return result;
  });
  ctx.effect(() => () => clearTimeout(healthTimer), 'dsh-local-plugins: health timer');
  // Only the exit code tells a shutdown from a crash: dsh also disposes its plugins after
  // an uncaught error, then exits 1. It exits 0 on SIGTERM and 130 on Ctrl-C.
  process.once('exit', (code) => { if (code === 0 || code === 130) mgr.cleanExit(); });
  // Closing dsh's terminal kills it without disposing anything, which would read as a
  // crash. Record it as a shutdown, then let the signal end the process as before.
  ctx.effect(() => {
    const onHangup = () => {
      if (process.listenerCount('SIGHUP')) return; // somebody else decides what a hangup does
      mgr.cleanExit();
      process.kill(process.pid, 'SIGHUP');
    };
    process.once('SIGHUP', onHangup);
    return () => process.off('SIGHUP', onHangup);
  }, 'dsh-local-plugins: hangup marker');

  // Looked up per request, and only with ctx.get: reading ctx.connection without
  // declaring it throws on dsh 0.2, and dsh may provide it after this plugin starts.
  const handler = createHandler({ mgr, ops, env, port: () => ctx.webServer.port, get connection() { return ctx.get?.('connection'); }, logger });
  ctx.effect(() => ctx.webServer.register({ kind: 'prefix', path: API, handler, auth: 'required' }), 'dsh-local-plugins: api route');

  // Quiet update check shortly after boot; nothing is pulled. It runs outside
  // the exclusive ops queue so it never makes a user's click wait or fail.
  // If the network is not up yet (common right after login or a daemon restart),
  // retry a few times instead of leaving every git origin marked unreachable.
  ctx.effect(() => {
    let timer;
    const attempt = (n) => {
      timer = setTimeout(() => {
        mgr.checkUpdates({})
          .then((r) => { if (r.offline && n < 4) { logger.warn('update check: no network yet, retrying (%d/4)', n + 1); attempt(n + 1); } })
          .catch((err) => logger.warn('startup update check failed: %s', err.message));
      }, n === 0 ? 5000 : 15_000);
    };
    attempt(0);
    return () => clearTimeout(timer);
  }, 'dsh-local-plugins: startup update check');
}
