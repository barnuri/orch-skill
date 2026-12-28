// Regressions for the R55 and R56 gaps: service-start fence, requirement gap creation, node binding and holds.
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as spawn from "../../core/adapters/spawn.ts";
import { main } from "../../core/cli.ts";
import { dispatchNodeJob } from "../../core/commands/dispatch.ts";
import { holdSafeAction, reconcileNodeHolds } from "../../core/runs/node-recovery.ts";
import { autoCleanup, cleanEnv, editJson, nodeOf, runState, seedHome } from "../helpers";

autoCleanup();
const saved = process.env;
afterEach(() => {
  mock.restore();
  process.env = saved;
});

async function setup() {
  const home = seedHome();
  process.env = cleanEnv({ HARNESS_ORCH_HOME: home, ORCH_EVENT_ADVANCE: "0" });
  spyOn(process.stdout, "write").mockReturnValue(true);
  spyOn(process.stderr, "write").mockReturnValue(true);
  const starts = mock(async () => ({ jobId: "fake" }));
  spawn.setSpawnNode(starts);
  expect(await main(["run", "start", "audit", "--id", "r"])).toBe(0);
  expect(await main(["node", "add", "r", "a", "work", "--profile", "claude-default", "--prompt", "work"])).toBe(0);
  const edit = (fn: (s: any) => void) => editJson(join(home, "runs/r/state.json"), fn);
  edit((s) => { s.repo = home; });
  return { home, starts, edit };
}

const start = (home: string, o: Parameters<typeof dispatchNodeJob>[4]) => dispatchNodeJob(home, "r", "a", ["--profile", "claude-default", "work"], o);

for (const [name, off] of [
  ["manual mode", (s: any) => { s.auto_dispatch = false; }],
  ["a live automation pause", (s: any) => { s.automation_pause = { until: Date.now() + 3_600_000, set_at: Date.now(), restore: {} }; }],
] as const) {
  test(`${name} refuses a service start and keeps a person's start`, async () => {
    const t = await setup();
    t.edit(off);
    expect((await start(t.home, { automatic: true, service: true })).rc).not.toBe(0);
    expect(t.starts).toHaveBeenCalledTimes(0);
    expect(nodeOf(t.home, "r", "a").status).toBe("waiting");
    expect((await start(t.home, {})).rc).toBe(0);
  });
}

test("a legacy manual hold needs --force for an ordinary dispatch", async () => {
  const t = await setup();
  t.edit((s) => { s.nodes[0].hold = "maintenance"; });
  expect((await start(t.home, {})).rc).not.toBe(0);
  expect(nodeOf(t.home, "r", "a").hold).toBe("maintenance");
  expect((await start(t.home, { force: true })).rc).toBe(0);
});

function liveJob(home: string): void {
  const dir = join(home, "jobs/bound");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "node"), "r/a\n");
  writeFileSync(join(dir, "pid"), `${process.pid}\n`);
}

test("an expired stale hold stays while a bound job lives, and the action is saved", async () => {
  const t = await setup();
  expect(await main(["node", "hold", "r", "a", "--kind", "stale", "--owner", "o", "--reason", "x", "--ttl", "10s", "--next-check", "30s"])).toBe(0);
  const hold = runState(t.home, "r").nodes[0].temp_hold;
  expect(hold.next_check_ms).toBeLessThanOrEqual(hold.expires_at_ms);
  liveJob(t.home);
  await reconcileNodeHolds("r", hold.expires_at_ms + 1);
  const kept = runState(t.home, "r").nodes[0].temp_hold;
  expect(kept.action).toBe("job-live-keep");
  expect(holdSafeAction(kept)).toContain("do not start another");
});

test("a node with a live bound job cannot be held", async () => {
  const t = await setup();
  liveJob(t.home);
  expect(await main(["node", "hold", "r", "a", "--kind", "manual", "--owner", "o", "--reason", "x", "--ttl", "10m"])).toBe(2);
});

test("a dependency hold waits for an after-all dependency", async () => {
  const t = await setup();
  expect(await main(["node", "add", "r", "gate", "gate", "--profile", "claude-default", "--parallel"])).toBe(0);
  expect(await main(["node", "update", "r", "gate", "--after", "*"])).toBe(0);
  expect(await main(["node", "hold", "r", "gate", "--kind", "dependency", "--owner", "o", "--reason", "x", "--ttl", "10m"])).toBe(0);
  await reconcileNodeHolds("r", Date.now() + 1000);
  expect(nodeOf(t.home, "r", "gate").temp_hold.action).toBe("wait-dependency");
});
