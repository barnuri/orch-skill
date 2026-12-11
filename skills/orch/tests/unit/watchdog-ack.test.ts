// `dispatch.ts watchdog ack <run> <kind>`: records the signature of the current goal stall in goal-ack.json.
import { test, expect } from "bun:test";
import { join } from "node:path";
import { orch, seedHome, writeJson, readJson, autoCleanup } from "../helpers";
autoCleanup();

test("watchdog ack writes and merges the stall signature, and refuses a kind with no stall", () => {
  const home = seedHome();
  const o = orch(home);
  const dir = join(home, "watchdog", "r1");
  writeJson(join(dir, "goal-loop.json"), {
    stalls: {
      "watch-missing": { signature: "run-watch", since: 1, lastNudged: null, count: 0 },
      "ready-undispatched": { signature: "a,b", since: 1, lastNudged: 1, count: 1 },
    },
  });
  const first = o("watchdog", "ack", "r1", "watch-missing");
  expect(first.rc).toBe(0);
  expect(first.out).toBe("acked watch-missing run-watch\n");
  expect(o("watchdog", "ack", "r1", "ready-undispatched").out).toBe("acked ready-undispatched a,b\n");
  const acks = readJson(join(dir, "goal-ack.json"));
  expect(acks["watch-missing"].signature).toBe("run-watch");
  expect(acks["ready-undispatched"].signature).toBe("a,b");
  expect(Number.isNaN(Date.parse(acks["watch-missing"].at))).toBe(false);

  const none = o("watchdog", "ack", "r1", "running-idle");
  expect(none.rc).toBe(1);
  expect(none.err).toMatch(/no open running-idle stall/);
  expect(o("watchdog", "ack", "r1").rc).toBe(2);
});
