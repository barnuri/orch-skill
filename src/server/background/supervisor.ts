import { herdrWatcherFor } from "../health/herdr-watcher";
import { pushHubFor } from "../push/hub";
import { existsSync, statSync } from "node:fs";
import { clearRemoteWatchdogStatus, heartbeatFile, setRemoteWatchdogStatus, type MainMessage, type WorkerMessage } from "./bridge";

export const RESTART_MIN_MS: number = 1_000;
export const RESTART_MAX_MS: number = 30_000;

/** The worker touches this file on every snapshot tick; the API process restarts a worker whose heartbeat is older than HEARTBEAT_STALE_MS. */
export const HEARTBEAT_STALE_MS: number = 60_000;
export const HEARTBEAT_CHECK_MS: number = 10_000;

export { heartbeatFile };

export interface BackgroundOptions {
  /** The worker script (tests pass a tiny fake). */
  workerUrl?: string;
  staleMs?: number;
  checkMs?: number;
  minDelayMs?: number;
  /** Called after each worker start, with the start count (1 = first start). */
  onSpawn?: (count: number) => void;
}

export interface Background {
  /** Stops the worker for good (shutdown). Resolves once it is terminated. */
  stop(): void;
}

/**
 * Runs the watchers off the API event loop in one Bun Worker and restarts it with a backoff when it dies.
 * The API process keeps serving requests; it receives the watchdog and herdr snapshots and push notifications
 * as messages. `stop()` must run before shutdown pauses runs, so the watchdog cannot resume them meanwhile.
 */
export function startBackground(home: string, log: (line: string) => void = (l) => process.stderr.write(`background: ${l}\n`), opts: BackgroundOptions = {}): Background {
  let worker: Worker | null = null;
  let stopped = false;
  const minDelay = opts.minDelayMs ?? RESTART_MIN_MS;
  const staleMs = opts.staleMs ?? HEARTBEAT_STALE_MS;
  let delay = minDelay;
  let spawns = 0;
  let startedAt = 0;
  let killWorker: ((why: string) => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onMessage = (m: WorkerMessage): void => {
    switch (m.type) {
      case "watchdog":
        setRemoteWatchdogStatus(home, m.status);
        break;
      case "herdr":
        herdrWatcherFor(home).setRemote(m.health as never);
        break;
      case "notify":
        void pushHubFor(home).notify(m.category as never, m.input as never).catch(() => {});
        break;
      case "ready":
        delay = minDelay;
        break;
    }
  };

  const spawn = (): void => {
    if (stopped) return;
    const w = new Worker(opts.workerUrl ?? new URL("./worker.ts", import.meta.url).href);
    worker = w;
    startedAt = Date.now();
    spawns += 1;
    const died = (why: string): void => {
      if (worker !== w) return;
      worker = null;
      clearRemoteWatchdogStatus(home);
      if (stopped) return;
      log(`worker ${why}; restart in ${delay} ms`);
      timer = setTimeout(spawn, delay);
      delay = Math.min(delay * 2, RESTART_MAX_MS);
    };
    w.onmessage = (event: MessageEvent<WorkerMessage>): void => onMessage(event.data);
    w.onerror = (event: ErrorEvent): void => died(`error: ${event.message}`);
    w.addEventListener("close", () => died("closed"));
    const start: MainMessage = { type: "start", home };
    w.postMessage(start);
    killWorker = (why: string): void => {
      died(why);
      w.terminate();
    };
    opts.onSpawn?.(spawns);
  };
  spawn();

  // Heartbeat watchdog: a worker that is alive but stuck (no heartbeat for staleMs) is terminated and restarted.
  const beat = setInterval(() => {
    if (stopped || worker === null || killWorker === null) return;
    const f = heartbeatFile(home);
    const last = existsSync(f) ? Math.max(statSync(f).mtimeMs, startedAt) : startedAt;
    if (Date.now() - last >= staleMs) killWorker(`heartbeat stale ${Math.round((Date.now() - last) / 1000)} s`);
  }, opts.checkMs ?? HEARTBEAT_CHECK_MS);

  return {
    stop: (): void => {
      stopped = true;
      clearInterval(beat);
      if (timer !== null) clearTimeout(timer);
      worker?.terminate();
      worker = null;
      clearRemoteWatchdogStatus(home);
    },
  };
}
