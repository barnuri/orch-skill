// Temporary run automation pause: turns off auto_dispatch and idle_autopilot for a bounded time, then restores
// only the switches that were on before AND that nobody changed by hand since. Pure functions on the run state.
export interface AutomationPause {
  until: number;
  set_at: number;
  /** Switches to restore at expiry. A manual `run set` on a switch removes its entry. */
  restore: { auto_dispatch?: true; idle_autopilot?: true | "unset" };
}

export type PauseRun = { auto_dispatch?: boolean; idle_autopilot?: boolean; automation_pause?: AutomationPause | null };

export const MAX_PAUSE_MS = 24 * 3_600_000;

/** Apply a pause. A second pause while one is active extends `until` and keeps the original restore list. */
export function applyPause(run: PauseRun, nowMs: number, durMs: number): AutomationPause {
  const ms = Math.min(Math.max(durMs, 1000), MAX_PAUSE_MS);
  const prior = run.automation_pause;
  const restore: AutomationPause["restore"] = prior ? { ...prior.restore } : {};
  if (!prior) {
    if (run.auto_dispatch === true) restore.auto_dispatch = true;
    if (run.idle_autopilot === true) restore.idle_autopilot = true;
    else if (run.idle_autopilot === undefined) restore.idle_autopilot = "unset";
  }
  if (restore.auto_dispatch) run.auto_dispatch = false;
  if (restore.idle_autopilot) run.idle_autopilot = false;
  run.automation_pause = { until: nowMs + ms, set_at: prior?.set_at ?? nowMs, restore };
  return run.automation_pause;
}

/** A manual choice of a switch wins: drop it from the restore list. */
export function noteManualSwitch(run: PauseRun, key: "auto_dispatch" | "idle_autopilot"): void {
  const p = run.automation_pause;
  if (p) delete p.restore[key];
}

export const pauseExpired = (run: PauseRun, nowMs: number): boolean => !!run.automation_pause && run.automation_pause.until <= nowMs;

/** Restore the saved switches and clear the pause. `force` ends it before `until`. Returns the restored keys. Idempotent. */
export function endPause(run: PauseRun, nowMs: number, force = false): string[] {
  const p = run.automation_pause;
  if (!p || (!force && p.until > nowMs)) return [];
  const done: string[] = [];
  if (p.restore.auto_dispatch) { run.auto_dispatch = true; done.push("auto_dispatch"); }
  if (p.restore.idle_autopilot === true) { run.idle_autopilot = true; done.push("idle_autopilot"); }
  else if (p.restore.idle_autopilot === "unset") { delete run.idle_autopilot; done.push("idle_autopilot"); }
  run.automation_pause = null;
  return done;
}

/** "30m", "2h", "90s" or bare minutes to ms; null when invalid. */
export function parseDuration(s: string): number | null {
  const m = /^(\d+)(s|m|h)?$/.exec(s);
  if (!m) return null;
  return Number(m[1]) * ({ s: 1000, m: 60_000, h: 3_600_000 }[m[2] ?? "m"] as number);
}

/** Set by the service (engine, watchdog, health) on the dispatch commands it starts by itself. */
export const SERVICE_START_ENV = "ORCH_SERVICE_START";

/** True when a start the service makes by itself must not happen: automation is switched off or paused. */
export const serviceStartBlocked = (run: PauseRun, service: boolean, nowMs: number = Date.now()): boolean =>
  service && (run.auto_dispatch === false || (run.automation_pause?.until ?? 0) > nowMs);
