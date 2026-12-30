import { parseDuration } from "../runs/automation-pause.ts";
import type { WatchdogWait } from "../runs/watchdog-wait.ts";
import { orchHome } from "../state/home.ts";
import { mutateRun, resolveRun } from "./node.ts";
import { loadLedger } from "./req.ts";

export const WATCHDOG_WAIT_USAGE = `dispatch.ts watchdog wait <run> [--req <id>] (--until <ISO-time|30m> | --event <name> | --clear)
dispatch.ts watchdog signal <run> <name>`;

function usage(): number {
  process.stderr.write(`usage: ${WATCHDOG_WAIT_USAGE}\n`);
  return 2;
}

export async function watchdogWait(args: string[], signal = false): Promise<number> {
  const [arg, ...rest] = args;
  if (!arg) { return usage(); }
  const scoped = !signal && rest[0] === "--req";
  const requirement = scoped ? rest[1] : undefined;
  const [mode, value, extra] = signal ? ["--signal", ...rest] : rest.slice(scoped ? 2 : 0);
  if ((scoped && !requirement) || extra !== undefined || (mode === "--clear" ? value !== undefined : !value?.trim())) {
    return usage();
  }
  const now = Date.now();
  let wait: WatchdogWait | undefined;
  if (mode === "--until" && value) {
    const duration = parseDuration(value);
    const until = duration === null ? Date.parse(value) : now + duration;
    if (!Number.isFinite(until) || until <= now) { return usage(); }
    wait = { requirement, until };
  } else if (mode === "--event" && value) {
    wait = { requirement, event: value };
  } else if (!signal && mode !== "--clear") {
    return usage();
  }
  const home = orchHome();
  const run = await resolveRun(home, arg);
  if (!run || run === ".." || /[\\/]/.test(run)) { return usage(); }
  if (wait && requirement && !(await loadLedger(home, run)).requirements.some((r) => r.id === requirement)) {
    process.stderr.write(`watchdog wait: unknown requirement ${requirement}\n`);
    return 2;
  }
  return mutateRun(home, run, (state) => {
    const waits: WatchdogWait[] = state.watchdog_waits ?? [];
    const remaining = waits.filter((w) => {
      if ("until" in w && w.until <= now) { return false; }
      return signal ? !("event" in w && w.event === value) : w.requirement !== requirement;
    });
    if (wait) { remaining.push(wait); }
    state.watchdog_waits = remaining;
  });
}
