// Background worker: every watcher that used to share the API event loop. It runs in a Bun Worker started by
// `startBackground` (supervisor.ts). Jobs are detached processes, so they never depend on this thread.
import { herdrWatcherFor, startHerdrWatcher } from "../health/herdr-watcher";
import { startBootResume } from "../runs/boot-resume";
import { startTicker } from "../schedules/ticker";
import { deliverReminder } from "../reminders/deliver";
import { startRunWatcher } from "../push/run-watcher";
import { startWatchdog } from "../watchdog/watchdog-service";
import { startOrchestratorRotation } from "../watchdog/orchestrator-rotation";
import { startHubModelSync } from "../models/hub-sync";
import { isMainThread } from "node:worker_threads";
import { closeSync, mkdirSync, openSync, utimesSync } from "node:fs";
import { dirname } from "node:path";
import { heartbeatFile } from "./bridge";
import type { MainMessage, WorkerMessage } from "./bridge";

export const SNAPSHOT_EVERY_MS: number = 3_000;

declare const self: Worker;
const post = (m: WorkerMessage): void => postMessage(m);

/** Starts every watcher and the snapshot loop; returns the stop function. */
export function startBackgroundWatchers(home: string, send: (m: WorkerMessage) => void): () => void {
  // Reminders are delivered here (inbox, push, Slack). Posting into the attached chat needs the chat service, so the API
  // process does it: ChatAutomation sweeps inbox entries that name a chat and are not yet posted.
  startTicker(home, (h, schedule, at) =>
    deliverReminder(h, schedule as never, at, { notify: (category, input) => send({ type: "notify", category, input }) }),
  );
  startHerdrWatcher(home);
  const watchdog = startWatchdog(home);
  startOrchestratorRotation(home);
  const stopRunWatcher = startRunWatcher(home, (category, input) => send({ type: "notify", category, input }));
  startBootResume(home);
  startHubModelSync(home);
  const beat = heartbeatFile(home);
  const publish = (): void => {
    try {
      mkdirSync(dirname(beat), { recursive: true });
      closeSync(openSync(beat, "a"));
      const now = new Date();
      utimesSync(beat, now, now);
    } catch {
      // Retried at the next tick; a stale heartbeat makes the API process restart this worker.
    }
    try {
      send({ type: "watchdog", status: watchdog.status() });
      send({ type: "herdr", health: herdrWatcherFor(home).latest() });
    } catch {
      // A failed snapshot is retried at the next tick.
    }
  };
  publish();
  const timer = setInterval(publish, SNAPSHOT_EVERY_MS);
  return () => {
    clearInterval(timer);
    stopRunWatcher();
    watchdog.stop();
  };
}

if (!isMainThread) {
  self.onmessage = (event: MessageEvent<MainMessage>): void => {
    if (event.data?.type === "start") {
      startBackgroundWatchers(event.data.home, post);
      post({ type: "ready" });
    }
  };
}
