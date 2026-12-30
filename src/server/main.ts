import type { Server } from "bun";
import type { ServerOptions } from "./types/server-options";
import { resolve } from "node:path";

import { buildApp, startHttpsServer, startServer } from "./app";
import { readTlsConfig } from "./tls/config";
import { TlsManager } from "./tls/manager";
import { writeTlsStatus } from "./tls/status-file";
import type { TlsMaterial } from "./tls/sources";
import { startCliSocket } from "./cli-socket";
import { SERVE_USAGE, parseServeArgs, urlsFor } from "./cli";
import { ensureHome } from "./files/ensure-home";
import { clearPidMarker, writeServeMarkers } from "./files/marker-files";
import { ensureToken } from "./files/token-file";
import { digestToken } from "./http/auth";
import { startIsolatedApi } from "./isolated-api";
import { drainListeners } from "./http/drain";
import { pauseRunsOnShutdown } from "./runs/shutdown-pause";
import { startBackground, type Background } from "./background/supervisor";
import { startBackgroundWatchers } from "./background/worker";
import { pushHubFor } from "./push/hub";
import { sharedAutoUpdater } from "./sandbox/update/stack-update-registry";

export const MIN_BUN: string = ">=1.3.0";
export const EXIT_OK: number = 0;
export const EXIT_FAIL: number = 1;
export const EXIT_USAGE: number = 2;

const TEMPLATES_DIR: string = resolve(import.meta.dir, "../../skills/orch/templates");
const SHUTDOWN_SIGNALS = ["SIGINT", "SIGTERM"] as const;
const BIND_CODES = ["EADDRINUSE", "EACCES", "EADDRNOTAVAIL"] as const;

function bindCodeOf(err: unknown): string | null {
  if (!(err instanceof Error)) {
    return null;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" && BIND_CODES.includes(code as (typeof BIND_CODES)[number]) ? code : null;
}

// Plain HTTP is a deliberate trade-off, so the risk is restated on every boot rather than
// buried in a doc. stderr, not stdout: bash `ui` tails the log but only echoes its own URL.
function banner(home: string, host: string, port: number, requireToken: boolean, requireRemoteToken: boolean): string {
  const reach = reachSummary(requireToken, requireRemoteToken);
  const hints: string[] = [];
  if (!requireToken) {
    hints.push("Pass --require-token to demand it locally too.");
  }
  if (requireRemoteToken) {
    hints.push("Pass --allow-remote to drop the token requirement for other peers.");
  }
  return [
    `serve: plain HTTP on ${host}:${port} — ${reach}.`,
    `Token: ${home}/serve.token (0600); trash it and restart to rotate.`,
    ...hints,
    "Ctrl-C to stop.",
  ].join(" ");
}

function reachSummary(requireToken: boolean, requireRemoteToken: boolean): string {
  if (!requireToken && !requireRemoteToken) {
    return "every request is unauthenticated";
  }
  if (!requireToken && requireRemoteToken) {
    return "requests from this machine need no token; anyone else on the network needs it";
  }
  if (requireToken && !requireRemoteToken) {
    return "requests from this machine need the bearer token; anyone else on the network needs none";
  }
  return "every request needs the bearer token";
}

function startJobs(home: string): Background | null {
  let background: Background;
  if (process.env["ORCH_BACKGROUND"] === "off") {
    return null; // Debug only. This does not disable writes in combined mode.
  } else if (process.env["ORCH_BACKGROUND"] === "inline") {
    const stop = startBackgroundWatchers(home, (m) => {
      if (m.type === "notify")
        void pushHubFor(home)
          .notify(m.category as never, m.input as never)
          .catch(() => {});
    });
    background = { stop };
  } else {
    background = startBackground(home);
  }
  // Only the owner may run the scheduled updater.
  const updater = sharedAutoUpdater(home);
  updater.start();
  return { stop() { updater.stop(); background.stop(); } };
}

function onShutdown(stop: (signal: string) => Promise<void>): void {
  let stopping = false;
  for (const signal of SHUTDOWN_SIGNALS) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      void stop(signal).then(() => process.exit(EXIT_OK), () => process.exit(EXIT_FAIL));
    });
  }
}

/**
 * Foreground entrypoint: `dispatch.ts serve` execs it, `ui` nohups it. Owns the whole
 * lifecycle — seed ORCH_HOME, mint the token, bind, publish the `serve/` markers bash polls —
 * and never opens a browser; bash `ui` does that.
 */
export async function main(argv: readonly string[]): Promise<number> {
  if (!Bun.semver.satisfies(Bun.version, MIN_BUN)) {
    process.stderr.write(`serve: Bun >= 1.3 required (found ${Bun.version})\n`);
    return EXIT_FAIL;
  }

  let args;
  try {
    args = parseServeArgs(argv);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.stderr.write(`usage: ${SERVE_USAGE}\n`);
    return EXIT_USAGE;
  }

  // --role is deliberately on this foreground entry point, not the marker-owning desktop launcher.
  if (args.role === "api") {
    const api = startIsolatedApi(args);
    onShutdown(() => drainListeners([api]));
    process.stdout.write(`http://${args.host}:${api.port}/\n`);
    return new Promise<never>(() => {});
  }
  ensureHome(args.home, TEMPLATES_DIR);
  if (args.role === "executor") {
    const socket = startCliSocket(args.home);
    const jobs = startJobs(args.home);
    onShutdown(async (signal) => {
      jobs?.stop();
      socket?.stop();
      if (signal === "SIGTERM") await pauseRunsOnShutdown(args.home);
    });
    process.stderr.write("serve: executor started without HTTP\n");
    return new Promise<never>(() => {});
  }
  const token = ensureToken(args.home);

  // HTTPS is opt-in: the manager exists only when https_port is non-zero, and nothing is generated before.
  const tlsConfig = readTlsConfig(args.home);
  const manager =
    tlsConfig.httpsPort > 0 ? new TlsManager(args.home, tlsConfig, (m) => void swapHttps(m).catch(() => {})) : null;
  let httpsServer: Server<undefined> | null = null;
  let options: ServerOptions;

  let closing = false;
  const publish = (): void => {
    if (manager !== null) writeTlsStatus(args.home, manager.status());
  };
  const bindHttps = (m: TlsMaterial): void => {
    if (manager === null || closing) return;
    try {
      httpsServer = startHttpsServer(options, tlsConfig.httpsPort, { cert: m.cert, key: m.key }, api);
      manager.setListening(true);
    } catch (err) {
      httpsServer = null;
      const code = bindCodeOf(err);
      manager.setListening(
        false,
        code === null
          ? "HTTPS listener failed to start (certificate rejected)"
          : `cannot bind HTTPS port ${tlsConfig.httpsPort}: ${code}`,
      );
    }
    publish();
  };
  async function swapHttps(m: TlsMaterial): Promise<void> {
    if (httpsServer !== null) await drainListeners([httpsServer]);
    if (closing) return;
    httpsServer = null;
    bindHttps(m);
  }

  let server: Server<undefined>;
  let api: ReturnType<typeof buildApp>;
  try {
    options = {
      home: args.home,
      host: args.host,
      port: args.port,
      tokenDigest: digestToken(token),
      requireToken: args.requireToken,
      requireRemoteToken: args.requireRemoteToken,
      harnesses: args.harnesses,
      outcomes: args.outcomes,
      httpsPort: tlsConfig.httpsPort,
      secureLinkHint: tlsConfig.secureLinkHint,
      ...(process.env.AGENT_SANDBOX_URL?.trim() ? { agentSandboxUrl: process.env.AGENT_SANDBOX_URL.trim() } : {}),
      ...(manager === null ? {} : { tls: manager }),
    };
    api = buildApp(options);
    server = startServer(options, api);
  } catch (err) {
    const code = bindCodeOf(err);
    if (code === null) {
      throw err;
    }
    process.stderr.write(`serve: cannot bind ${args.host}:${args.port}: ${code}\n`);
    return EXIT_FAIL;
  }

  // `server.port` is undefined only for a unix-socket bind, which this server never does.
  const port = server.port ?? args.port;
  // Handlers first: a SIGTERM that lands while the background workers start must still stop cleanly.
  let background: Background | null = null;
  onShutdown(async (signal) => {
    closing = true;
    manager?.stopTimer();
    background?.stop();
    const listeners = httpsServer ? [server, httpsServer] : [server];
    await Promise.all([drainListeners(listeners), signal === "SIGTERM" ? pauseRunsOnShutdown(args.home) : Promise.resolve()]);
    clearPidMarker(args.home, process.pid);
  });
  // pid lands last: bash treats a pid marker as proof the port is already bound.
  writeServeMarkers(args.home, { host: args.host, port, pid: process.pid });

  // The only place the token is printed.
  for (const url of urlsFor(args.host, port, token, args.requireToken, args.requireRemoteToken)) {
    process.stdout.write(`${url}\n`);
  }
  process.stderr.write(`${banner(args.home, args.host, port, args.requireToken, args.requireRemoteToken)}\n`);

  const cliSocket = startCliSocket(args.home);
  if (cliSocket) process.on("exit", () => cliSocket.stop());
  if (manager !== null) {
    // After HTTP is up: any failure here (certificate code, port busy) only ever costs the HTTPS listener.
    try {
      const m = await manager.load();
      if (m !== null) {
        bindHttps(m);
        process.stderr.write(`serve: HTTPS on port ${tlsConfig.httpsPort} (opt-in; HTTP stays the default)\n`);
      } else {
        process.stderr.write(`serve: HTTPS is off: ${manager.status().problem ?? "no certificate"}\n`);
        publish();
      }
      if (!closing) manager.startTimer();
      process.on(
        "SIGHUP",
        () =>
          void manager
            .check()
            .then(publish)
            .catch(() => {}),
      );
    } catch (err) {
      process.stderr.write(`serve: HTTPS is off: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  // Every watcher (schedule ticker, herdr health, watchdog with auto-dispatch, reconcile/sync, deploy and llm-hub watch,
  // coordinator rotation, run/schedule push notifications, boot-resume, hub model sync) runs in one Bun Worker, so the
  // API loop only serves requests. ORCH_BACKGROUND=inline keeps them on the API loop and off starts none (debugging only).
  if (!closing) background = startJobs(args.home);
  // Resolves only on an unhandled fault; the signal handlers exit the process.
  await new Promise<never>(() => {});
  return EXIT_OK;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
