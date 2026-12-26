import { afterEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { join } from "node:path";
import { actionsLog, WatchdogService } from "../../../../src/server/watchdog/watchdog-service";
import * as spawn from "../../core/adapters/spawn.ts";
import { main } from "../../core/cli.ts";
import * as repo from "../../core/runs/repo.ts";
import { autoCleanup, cleanEnv, events, nodeOf, readText, seedHome } from "../helpers";
import type { WatchdogAction } from "../../../../src/shared/types/watchdog";

autoCleanup();
const run = "epoch";
const id = "worker";
const originalEnv = process.env;
const lostThresholdMs = 120_000;
const retrySeconds = 2;
const firstError = "4 failures in 2 files";

afterEach(() => {
  setSystemTime();
  mock.restore();
  process.env = originalEnv;
});

async function node(command: string, ...args: string[]) {
  expect(await main(["node", command, run, id, ...args])).toBe(0);
}

const result = (summary: string) => node("result", "--verdict", "partial", "--summary", summary, "--follow-up", "inspect");

async function setup(rule: "lost" | "takeover") {
  const home = seedHome();
  process.env = cleanEnv({
    HOME: home, HARNESS_ORCH_HOME: home, ORCH_EVENT_ADVANCE: "0", ORCH_OWNER_FILL: "0",
    ORCH_AUTO_RETRY_BASE_SECS: String(retrySeconds),
    ORCH_AUTO_DISPATCH: "1", ORCH_LOAD_GATE: "1", ORCH_LOAD_FILE: join(home, "load"), OTEL_SDK_DISABLED: "true",
  });
  await Bun.write(join(home, "load"), "0");
  spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network request"));
  spyOn(repo, "gitToplevel").mockReturnValue(home);
  spyOn(process.stdout, "write").mockReturnValue(true);
  const starts = spyOn(spawn, "spawnNode").mockResolvedValue({ jobId: "offline" });
  const read = () => nodeOf(home, run, id);
  const history = () => events(home, run);
  const due = () => {
    const deadline = Date.parse(read().next_retry_at);
    expect(Number.isFinite(deadline)).toBe(true);
    setSystemTime(deadline + 1000);
    expect(Date.now()).toBeGreaterThan(deadline);
  };
  expect(await main(["run", "start", run, "--id", run])).toBe(0);
  await node("add", "work", "--profile", "claude-default", "--prompt", "verify work");
  await node("update", "running");
  await result("first");
  if (rule === "takeover") {
    await node("update", "error", "--error", firstError);
    due();
  }
  expect(read().attempt_count).toBe(0);

  // Interleave the competing writer at the dispatcher boundary, not before the watchdog selects its action.
  async function evaluate(compete?: () => Promise<void>) {
    let selected: string | undefined;
    let prior: ReturnType<typeof snapshot> | undefined;
    const dog = new WatchdogService(home, {
      lostAfterMs: lostThresholdMs,
      engineStart: async () => 0,
      health: () => rule === "takeover" ? null : {
        run, at: new Date().toISOString(), max_parallel: 1, running: 1, slots: 0, ready: [], changes: [],
        nodes: [{ id, status: "running", health: "dead", owner_id: null, last_activity: null, idle_min: 0, note: null }],
      },
      run: async args => {
        if (args[0] !== "node" || args[2] !== run || args[3] !== id || !["update", "retry"].includes(args[1] ?? "")) { return 0; }
        if (selected === undefined) {
          selected = read().status;
          await compete?.();
          prior = snapshot();
        }
        process.env.ORCH_EVENT_BY = "watchdog";
        return main(args);
      },
    });
    const tick = async () => {
      dog.engine.evaluate(run);
      await Promise.all([...dog.inflight, ...dog.engine.inflight]);
    };
    try {
      await tick();
      if (rule === "lost") {
        setSystemTime(Date.now() + lostThresholdMs + 1000);
        await tick();
      }
    } finally {
      dog.stop();
    }
    expect(selected).toBe(rule === "lost" ? "running" : "error");
    const actions = readText(actionsLog(home)).trim().split("\n").map((line): WatchdogAction => JSON.parse(line))
      .filter(action => action.node === id && action.rule === rule);
    expect(actions[0]?.action).toBe(rule === "lost" ? "node update error" : "node retry");
    if (!prior) { throw new Error("watchdog did not reach the CLI boundary"); }
    return { actions, prior };
  }
  function snapshot() {
    return { node: read(), events: history(), starts: starts.mock.calls.length };
  }
  function retried(error: string) {
    expect(starts).toHaveBeenCalledTimes(1);
    expect(history().filter(event => event.kind === "retry")).toHaveLength(1);
    expect(read().attempt_count).toBe(1);
    expect(read()).toMatchObject({ status: "running", job_id: "offline", result: null, attempts: [{ error, result: { summary: "first" } }] });
  }
  return { evaluate, snapshot, retried, due, read };
}

test("a queued lost update cannot undo cancellation or enable a retry on sync", async () => {
  const f = await setup("lost");
  const { actions, prior: cancelled } = await f.evaluate(() => node("cancel"));
  expect(cancelled).toMatchObject({ node: { status: "stopped", attempt_count: 0 }, starts: 0 });
  const immediate = f.snapshot();
  setSystemTime(Date.now() + (retrySeconds + 1) * 1000);
  expect(await main(["run", "sync", run])).toBe(0);
  expect({ immediate, synced: f.snapshot() }).toEqual({ immediate: cancelled, synced: cancelled });
  expect(actions).toHaveLength(1);
  expect(actions[0]?.rc ?? 0).toBeGreaterThan(0);
});

for (const error of ["tests failed", "different failure"]) {
  test(`a stale takeover cannot retry '${error}' after skipped → waiting at the same attempt count`, async () => {
    const f = await setup("takeover");
    const { actions, prior: replacement } = await f.evaluate(async () => {
      await node("update", "skipped");
      await node("update", "waiting");
      await node("update", "running");
      await result("different work");
      await node("update", "error", "--error", error);
      f.due();
    });
    expect(replacement).toMatchObject({
      node: { status: "error", error, attempt_count: 0, result: { summary: "different work" } }, starts: 0,
    });
    expect(f.snapshot()).toEqual(replacement);
    expect(actions).toHaveLength(1);
    expect(actions[0]?.rc ?? 0).toBeGreaterThan(0);
  });
}

test("an unchanged lost node enters error and retries once after backoff", async () => {
  const f = await setup("lost");
  const { actions } = await f.evaluate();
  expect(actions.map(action => action.action)).toEqual(["node update error", "node retry"]);
  expect(actions[0]?.rc).toBe(0);
  expect(f.read()).toMatchObject({ status: "error", error: "process died" });
  f.due();
  expect(await main(["run", "sync", run])).toBe(0);
  f.retried("process died");
});

test("takeover retries the selected due error exactly once", async () => {
  const f = await setup("takeover");
  const { actions } = await f.evaluate();
  expect(actions[0]?.rc).toBe(0);
  f.retried(firstError);
});
