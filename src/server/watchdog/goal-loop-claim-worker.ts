import { join } from "node:path";

import { claimGoalSlots } from "./goal-loop";
import { WatchdogService } from "./watchdog-service";

if (import.meta.main) {
  const home = process.env.HARNESS_ORCH_HOME;
  if (!home || !process.send) { throw new Error("The watchdog test worker needs a temporary home and IPC."); }
  const crash = process.argv[2];
  if (crash === "before") {
    claimGoalSlots(home, join(home, "watchdog", "r1"), () => process.exit(71));
  }
  let now = 0;
  const calls: string[] = [];
  const dog = new WatchdogService(home, {
    now: () => new Date(now),
    log: (line) => { if (!line.endsWith("rc=0")) { console.error(line); } },
    health: () => null,
    watchAlive: () => true,
    run: async (args) => {
      if (crash === "after" && args[1] === "tell") { process.exit(72); }
      calls.push(args.join(" "));
      return 0;
    },
    engineStart: async () => { calls.push("engine start"); return 0; },
  });
  process.on("message", async (time: number) => {
    if (time < 0) { process.disconnect?.(); return; }
    now = time;
    dog.engine.evaluate("r1");
    await Promise.all([...dog.inflight, ...dog.engine.inflight]);
    process.send?.(calls.splice(0));
  });
}
