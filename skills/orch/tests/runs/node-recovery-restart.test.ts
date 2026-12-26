import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { OrchLock } from "../../core/state/lock.ts";
import { autoCleanup, DISPATCH, events, listFiles, orch, REPO_ROOT, runCmdAsync, runState, seedHome, waitUntil } from "../helpers";
import type { TempHold } from "../../core/runs/node-recovery.ts";

autoCleanup();

async function watchdogTick(home: string, now: number): Promise<void> {
  const tick = await runCmdAsync([process.execPath, "-e", `
    import { WatchdogService } from "./src/server/watchdog/watchdog-service.ts";
    const fake = async () => 0;
    const dog = new WatchdogService(process.env.HARNESS_ORCH_HOME, {
      now: () => new Date(${now}), run: fake, engineStart: fake, health: () => null, sessionIdle: () => false,
    });
    try {
      dog.engine.evaluate("restart");
      await Promise.all([...dog.inflight, ...dog.engine.inflight]);
    } finally {
      dog.stop();
    }
  `], { home, cwd: REPO_ROOT });
  expect(tick.rc, tick.all).toBe(0);
  expect(tick.err).not.toMatch(/failed/);
}

test("watchdog restarts preserve next_check and locked dispatch and retry see one release", async () => {
  const home = seedHome();
  const o = orch(home);
  expect(o("run", "start", "Restart", "--id", "restart").rc).toBe(0);
  expect(o("node", "add", "restart", "a", "A", "--prompt", "go").rc).toBe(0);
  expect(o("node", "hold", "restart", "a", "--kind", "timed", "--owner", "test", "--reason", "cooldown",
    "--ttl", "150s", "--next-check", "1m").rc).toBe(0);
  const node = () => runState(home, "restart").nodes[0];
  const initial: TempHold = node().temp_hold;
  const minute = 60_000;
  const due = initial.set_at_ms + minute;
  expect(initial.next_check_ms).toBe(due);
  await watchdogTick(home, due);
  const next = due + minute;
  expect(node().temp_hold).toEqual({ ...initial, next_check_ms: next });
  await watchdogTick(home, next - 1);
  expect(node().temp_hold).toEqual({ ...initial, next_check_ms: next });

  const fake = join(home, "fake-start.ts");
  await Bun.write(fake, `
    if (process.argv[2] !== "start") { process.exit(2); }
    console.log("fake-" + process.pid);
  `);
  const env = {
    ORCH_DISPATCH: fake, ORCH_WORKER_RUNTIME: "local", ORCH_DIRECT: "1",
    ORCH_LOAD_GATE: "0", ORCH_NODE_DISPATCH_FORCE: "0", ORCH_AUTO_DISPATCH: "1", ORCH_DISPATCH_REPO: home,
  };
  function race(...flags: string[]) {
    const command = (verb: "dispatch" | "retry") => runCmdAsync([
      process.execPath, ...flags, DISPATCH, "node", verb, "restart", "a", "claude-native", "go",
    ], { home, env });
    return Promise.all([command("dispatch"), command("retry")]);
  }
  const held = await race();
  expect(held.map((r) => r.rc)).toEqual([75, 2]);
  for (const result of held) { expect(result.err).toContain("timed hold"); }
  expect(listFiles(join(home, "jobs"))).toEqual([]);
  await watchdogTick(home, next);
  expect(node().temp_hold.next_check_ms).toBe(initial.expires_at_ms);

  // Signal actual contention in each CLI process, without guessing how long startup takes.
  const probe = join(home, "lock-probe.ts");
  await Bun.write(probe, `
    import { OrchLock } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, "skills/orch/core/state/lock.ts")).href)};
    import { join } from "node:path";
    const acquire = OrchLock.prototype.acquire;
    OrchLock.prototype.acquire = async function () {
      const ok = await acquire.call(this);
      if (!ok && this.name === "node-restart-a") {
        await Bun.write(join(this.home, process.argv[3] + ".waiting"), "1");
      }
      return ok;
    };
  `);
  const lock = new OrchLock(home, "node-restart-a");
  expect(await lock.acquire()).toBe(true);
  const commands = race("--preload", probe);
  try {
    const queued = await waitUntil(() => ["dispatch", "retry"].every((v) => existsSync(join(home, v + ".waiting"))), 5);
    expect(queued).toBe(true);
    await watchdogTick(home, initial.expires_at_ms);
    expect(node()).toMatchObject({ status: "waiting", temp_hold: null });
  } finally {
    await lock.release();
    await commands;
  }
  const [dispatch, retry] = await commands;
  expect(dispatch.rc, dispatch.all).toBe(0);
  expect(retry.rc, retry.all).toBe(2);
  expect(retry.err).toMatch(/is (waiting|running), not error or skipped/);
  const job = dispatch.out.trim();
  expect(job).toMatch(/^fake-\d+$/);
  expect(listFiles(join(home, "jobs"))).toEqual([job]);
  expect(node()).toMatchObject({ status: "running", job_id: job, temp_hold: null });
  expect(events(home, "restart").filter((e) => e.kind === "hold-released")).toHaveLength(1);
}, 30_000);
