import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { StackPlan } from "../../../shared/dto/sandbox-update";
import { AutoUpdater, behindCount, rolloutOwnerBusy } from "./auto-update";
import { StackUpdateRunner } from "./stack-update-runner";
import { ownerPaths } from "./owner-paths";
import type { ApplyArgs, ScriptEvent, StackScript } from "./stack-script";

const row: StackPlan["rows"][number] = { id: "orch", label: "Orch", repo: "barnuri/orch-skill", runningRef: "x:sha-a", runningSha: "a", masterSha: "b", state: "behind", missing: [], missingTotal: 24, note: null };
const plan = (over: Partial<StackPlan> = {}): StackPlan => ({ checkedAt: "t", rows: [row], toBuild: ["orch"], runningTasks: [], ...over });

class Script implements StackScript {
  applied: ApplyArgs[] = [];
  ok = true;
  constructor(public p: StackPlan) {}
  async plan(): Promise<StackPlan> {
    return this.p;
  }
  async apply(args: ApplyArgs, on: (e: ScriptEvent) => void) {
    this.applied.push(args);
    on({ event: "result", result: { ok: this.ok, message: this.ok ? "Updated." : "Rolled back.", stage: this.ok ? null : "rollout", fix: null, rolledBack: !this.ok, applied: [] } });
    return { code: this.ok ? 0 : 1, stderr: "" };
  }
}

const mk = (p: StackPlan, busy: string | null = null) => {
  const home = mkdtempSync(join(tmpdir(), "orch-auto-"));
  const script = new Script(p);
  const runner = new StackUpdateRunner(home, script, undefined, ownerPaths(home, "linux"));
  return { home, script, runner, auto: new AutoUpdater(home, runner, () => new Date(), () => busy) };
};

describe("AutoUpdater", () => {
  test("default off, 30 min, until the owner approves", () => {
    const x = mk(plan());
    expect(x.auto.status()).toMatchObject({ enabled: false, intervalMinutes: 30, nextCheckAt: null });
    expect(() => x.auto.save({ enabled: true, intervalMinutes: 30 })).toThrow("explicitly enable");
  });

  test("idle and behind: runs the same update path without confirming tasks", async () => {
    const { auto, script, runner } = mk(plan());
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("started");
    for (let i = 0; i < 100 && runner.running; i += 1) await Bun.sleep(5);
    expect(script.applied).toEqual([{ confirmRunningTasks: false }]);
    expect(auto.status().behind).toBe(24);
  });

  test("a dashboard refresh and a later manual failure cannot replace an automatic success", async () => {
    const { auto, runner, script } = mk(plan());
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("started");
    const pending = Promise.withResolvers<StackPlan>();
    script.plan = () => pending.promise;
    const refresh = runner.statusRefreshing();
    expect(refresh.state).toBe("checking");
    expect(refresh.finishedAt).not.toBeNull();
    await Bun.sleep(0);
    expect(runner.status().state).toBe("checking");
    expect(auto.status().audit[0]?.action).toBe("done");
    pending.resolve(script.p);
    await runner.refreshPlan();

    script.ok = false;
    runner.start({ confirmRunningTasks: false });
    await Bun.sleep(0);
    expect(runner.status().state).toBe("failed");
    expect(auto.status().audit[0]).toMatchObject({ action: "done", reason: "Updated." });
    expect(auto.status().lastAutoUpdateAt).toBe(refresh.finishedAt);
    expect(await auto.tick()).toBe("started");
  });

  test("running tasks: skipped and audited", async () => {
    const { auto, script } = mk(plan({ runningTasks: [{ name: "t1", kind: "job", startedAt: null }] }));
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("skipped");
    expect(script.applied).toHaveLength(0);
    expect(auto.status().audit[0]?.reason).toContain("task");
  });

  test("rollout owner busy: skipped", async () => {
    const { auto, script } = mk(plan(), "node agent-sandbox/release-train is running");
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("skipped");
    expect(script.applied).toHaveLength(0);
    expect(auto.status().audit[0]?.reason).toContain("release-train");
  });

  test("off switch: no check", async () => {
    const { auto, script } = mk(plan());
    auto.save({ enabled: false, intervalMinutes: 60 });
    expect(await auto.tick()).toBe("skipped");
    expect(script.applied).toHaveLength(0);
    expect(auto.status().nextCheckAt).toBeNull();
  });

  test("up to date: nothing", async () => {
    const { auto, script } = mk(plan({ toBuild: [], rows: [{ ...row, state: "current", missingTotal: 0 }] }));
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("skipped");
    expect(script.applied).toHaveLength(0);
  });

  test("chart or values drift is reconciled even with no image build", async () => {
    const { auto, script } = mk(plan({ toBuild: [], drift: [{ kind: "values", actual: "old", desired: "new", action: "helm upgrade with merged values" }] }));
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("started");
    expect(script.applied).toHaveLength(1);
  });

  test("unverified images and unhealthy stacks are skipped with an action", async () => {
    const { auto, script } = mk(plan({ imagesVerified: false }));
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("skipped");
    expect(auto.status().audit[0]?.reason).toContain("image digests");
    script.p = plan({ healthy: false });
    expect(await auto.tick()).toBe("skipped");
    expect(auto.status().audit[0]?.reason).toContain("unhealthy");
    expect(script.applied).toHaveLength(0);
  });

  test("rolloutOwnerBusy reads live release-train nodes and rollout.lock", () => {
    const home = mkdtempSync(join(tmpdir(), "orch-own-"));
    mkdirSync(join(home, "runs", "r"), { recursive: true });
    writeFileSync(join(home, "runs", "r", "state.json"), JSON.stringify({ nodes: { "release-train-r9": { status: "done" }, other: { status: "running" } } }));
    expect(rolloutOwnerBusy(home)).toBeNull();
    writeFileSync(join(home, "runs", "r", "state.json"), JSON.stringify({ nodes: { "release-train-r9": { status: "running" } } }));
    expect(rolloutOwnerBusy(home)).toContain("release-train-r9");
    writeFileSync(join(home, "runs", "r", "state.json"), JSON.stringify({ nodes: [{ id: "release-train-r10", status: "running" }] }));
    expect(rolloutOwnerBusy(home)).toContain("release-train-r10");
    writeFileSync(join(home, "rollout.lock"), "");
    expect(rolloutOwnerBusy(home)).toContain("rollout.lock");
  });

  test("behindCount sums missing commits", () => {
    expect(behindCount(plan())).toBe(24);
    expect(behindCount(null)).toBe(0);
  });
});

describe("failed plan is not retried blindly", () => {
  test("same plan after a failure: skipped; changed master sha or running ref: retried", async () => {
    const { auto, script } = mk(plan());
    script.ok = false;
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("started");
    await Bun.sleep(0);
    expect(await auto.tick()).toBe("skipped");
    expect(auto.status().audit[0]?.reason).toContain("same plan");
    expect(script.applied).toHaveLength(1);
    script.p = plan({ rows: [{ ...row, masterSha: "c" }] });
    expect(await auto.tick()).toBe("started");
    await Bun.sleep(0);
    script.p = plan({ rows: [{ ...row, masterSha: "c", runningRef: "x:sha-d" }] });
    expect(await auto.tick()).toBe("started");
    expect(script.applied).toHaveLength(3);
  }, 15000);
});

describe("bounded recovery with a fake clock", () => {
  test("same broken plan: backoff, then a probe retry, growing; success resets", async () => {
    let t = Date.parse("2026-01-01T00:00:00Z");
    const home = mkdtempSync(join(tmpdir(), "orch-auto-"));
    const script = new Script(plan());
    script.ok = false;
    const runner = new StackUpdateRunner(home, script, undefined, ownerPaths(home, "linux"));
    const auto = new AutoUpdater(home, runner, () => new Date(t), () => null);
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("started");
    await Bun.sleep(0);
    t += 60_000;
    expect(await auto.tick()).toBe("skipped"); // inside the cooldown: no storm
    expect(script.applied).toHaveLength(1);
    t += 15 * 60_000;
    expect(await auto.tick()).toBe("started"); // probe without human input
    await Bun.sleep(0);
    t += 20 * 60_000;
    expect(await auto.tick()).toBe("skipped"); // backoff doubled to 30 min
    t += 11 * 60_000;
    script.ok = true;
    expect(await auto.tick()).toBe("started");
    await Bun.sleep(0);
    expect(script.applied).toHaveLength(3);
  }, 20000);

  test("a lock held by another owner still blocks a due retry", async () => {
    const { auto, script } = mk(plan(), "rollout.lock is held");
    auto.save({ enabled: true, intervalMinutes: 30, approval: "owner-enabled" });
    expect(await auto.tick()).toBe("skipped");
    expect(script.applied).toHaveLength(0);
  });
});
