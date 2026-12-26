// `run automation-pause <run> <duration>|--end|--expire`: a durable, expiring pause of auto_dispatch and idle_autopilot.
import { orchHome } from "../state/home.ts";
import { loadRun } from "../state/store.ts";
import { mutateRun } from "./node.ts";
import { ev } from "../runs/node.ts";
import { applyPause, endPause, parseDuration } from "../runs/automation-pause.ts";

const USAGE = "dispatch.ts run automation-pause <run-id> <30m|2h|90s>   pause auto_dispatch and idle_autopilot, restored at expiry\n  dispatch.ts run automation-pause <run-id> --end      restore now\n  dispatch.ts run automation-pause <run-id> --expire   restore only when due (the watchdog calls this)";

export async function runAutomationPause(args: string[]): Promise<number> {
  const [run = "", arg = ""] = args;
  if (!run || !arg || args.length !== 2) return (process.stderr.write(`usage: ${USAGE}\n`), 2);
  const home = orchHome();
  if (!(await loadRun(home, run))) return (process.stderr.write(`run ${run}: unknown run\n`), 2);
  const dur = arg.startsWith("--") ? null : parseDuration(arg);
  if (!arg.startsWith("--") && dur === null) return (process.stderr.write(`run automation-pause: bad duration ${arg}\n`), 2);
  if (arg.startsWith("--") && arg !== "--end" && arg !== "--expire") return (process.stderr.write(`usage: ${USAGE}\n`), 2);
  let msg = "";
  const rc = await mutateRun(home, run, (r: any, ctx: any) => {
    const nowMs = Date.parse(ctx.now) || Date.now();
    if (dur !== null) {
      const p = applyPause(r, nowMs, dur);
      msg = `automation paused until ${new Date(p.until).toISOString()}`;
    } else {
      const done = endPause(r, nowMs, arg === "--end");
      msg = done.length ? `automation restored: ${done.join(", ")}` : "automation: nothing to restore";
    }
    ev(ctx, "note", "", "", "", msg);
  });
  if (rc === 0) process.stdout.write(`${msg}: ${run}\n`);
  return rc;
}
