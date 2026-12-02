/**
 * What the module adds to a project's e2e config. The generated config every
 * run loads is
 *
 *   import config from './e2e.config.ts';
 *   import { withDagger } from '/opt/dagger-e2e/helpers/config.mjs';
 *   export default await withDagger(config);
 *
 * so this sees the config as the project evaluated it: conditions, spreads,
 * imports and environment variables included. The runner and every worker
 * load it, and e2e refuses configs that differ between them, so it depends
 * on nothing but the config and the environment.
 *
 *   DAGGER_E2E_SERVICE_PORTS  ports of the wired service, comma-separated;
 *                             set when there is one
 *   DAGGER_E2E_TARGETS        "explicit" when the caller selects targets with
 *                             --target, which leaves the config's as they are
 *   DAGGER_E2E_INSPECT        a file to describe the evaluated config in
 */

import { writeFileSync } from 'node:fs';

/** Why a target can't run in a Linux container, or undefined when it can. */
function unrunnable(target) {
  const engine = target.engine;
  // A mobile engine selects devices of its own unless a provider leases them.
  if (engine?.name === 'mobile' && engine.selectsDevice)
    return 'needs a local simulator or emulator';
  if (engine?.name === 'desktop') return 'needs macOS';
  if (engine?.name === 'electron') return 'needs a display server';
  return undefined;
}

function isLoopback(hostname) {
  const host = hostname.replace(/\.$/, '');
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '[::1]' ||
    /^127(\.\d{1,3}){3}$/.test(host)
  );
}

/** An app URL as e2e reads it: a missing scheme is http for loopback hosts, else https. */
function parseUrl(raw) {
  if (typeof raw !== 'string') return undefined;
  try {
    if (/^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/i.test(raw)) return new URL(raw);
    const probe = new URL(`https://${raw}`);
    return isLoopback(probe.hostname) ? new URL(`http://${raw}`) : probe;
  } catch {
    return undefined; // e2e reports it
  }
}

function localUrl(app) {
  const url = parseUrl(app?.url);
  return url && /^https?:$/.test(url.protocol) && isLoopback(url.hostname) ? url : undefined;
}

function portOf(url) {
  return url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
}

/**
 * A target whose app is the wired service: the service is already running, so
 * e2e must not start the app too. The URL stays as written, since its port is
 * forwarded to the service, except for a free port (0), which only a command
 * could serve. Replay cache entries are keyed by the app's identity, which
 * defaults to the URL, so a replaced URL keeps the identity of the original.
 */
function servedTarget(target, ports) {
  const url = localUrl(target.app);
  if (!url) return target;
  const { command: _command, readyUrl: _readyUrl, ...app } = target.app;
  if (portOf(url) !== 0) return { ...target, app };
  const served = new URL(url);
  served.port = String(ports[0]);
  return {
    ...target,
    app: { ...app, url: served.href, identity: app.identity ?? `${url.origin}${url.pathname}` },
  };
}

/**
 * The telemetry reporter. Workers construct reporters and never call them, so
 * the OpenTelemetry SDK loads with the first event, which only the runner
 * gets; events until then are kept, and carry their own timestamps.
 */
function telemetryReporter() {
  let reporter;
  let loading;
  let early = [];
  const start = async () => {
    try {
      const module = await import('../reporter/reporter.mjs');
      reporter = module.daggerReporter();
    } catch (error) {
      console.error(`dagger: no test telemetry: ${error.message}`);
      reporter = { onEvent() {}, async onRunFinished() {} };
    }
    for (const event of early) reporter.onEvent(event);
    early = [];
  };
  const load = () => {
    loading ??= start();
    return loading;
  };
  return {
    name: 'dagger',
    onEvent(event) {
      if (reporter) {
        reporter.onEvent(event);
      } else {
        early.push(event);
        load();
      }
    },
    async onRunFinished(run, signal) {
      await load();
      await reporter.onRunFinished(run, signal);
    },
  };
}

/** The project's agents, with the model from E2E_MODEL_* where `default` has none. */
async function agentsOf(config, env) {
  const fallback = config.agents?.default;
  if (!env.E2E_MODEL_PROVIDER || fallback?.model || fallback?.executor) return config.agents;
  const { modelFromEnv } = await import('../model/model.mjs');
  return { ...config.agents, default: { ...fallback, model: modelFromEnv(env) } };
}

function describe(config, kept, ports) {
  const cache = typeof config.cache === 'object' ? config.cache : {};
  return {
    cacheDir: cache.dir ?? '.e2e/cache',
    targets: (config.targets ?? []).map((target) => {
      const local = localUrl(target.app);
      return {
        name: target.name ?? target.platform ?? target.engine?.platform ?? '',
        engine: target.engine?.name ?? '',
        skipped: kept.includes(target) ? '' : unrunnable(target),
        // The loopback port the app is expected on, 0 when it has none.
        port: local ? portOf(local) : 0,
        app: !target.app?.url
          ? 'none'
          : !local
            ? 'remote'
            : ports.length > 0
              ? 'service'
              : target.app.command
                ? 'command'
                : 'unserved',
      };
    }),
  };
}

/** The project's config, as the module runs it. */
export async function withDagger(config, env = process.env) {
  if (typeof config !== 'object' || config === null || !Array.isArray(config.targets))
    return config; // e2e says what is wrong
  const ports = (env.DAGGER_E2E_SERVICE_PORTS ?? '').split(',').filter(Boolean).map(Number);
  const explicit = env.DAGGER_E2E_TARGETS === 'explicit';
  const kept = explicit ? config.targets : config.targets.filter((target) => !unrunnable(target));
  if (env.DAGGER_E2E_INSPECT)
    writeFileSync(env.DAGGER_E2E_INSPECT, JSON.stringify(describe(config, kept, ports)));
  if (kept.length === 0 && config.targets.length > 0) {
    const reasons = config.targets.map(
      (target) => `${target.name ?? target.engine?.platform} ${unrunnable(target)}`,
    );
    throw new Error(
      `no target of this project runs in a Linux container (${reasons.join('; ')}); select some with the module's targets setting to run them anyway`,
    );
  }
  const agents = await agentsOf(config, env);
  return {
    ...config,
    targets: ports.length > 0 ? kept.map((target) => servedTarget(target, ports)) : kept,
    reporters: [...(config.reporters ?? ['list']), telemetryReporter()],
    ...(agents ? { agents } : {}),
  };
}
