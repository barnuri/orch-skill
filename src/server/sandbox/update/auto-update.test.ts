import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { StackPlan } from "../../../shared/dto/sandbox-update";
import { AutoUpdater, behindCount, rolloutOwnerBusy } from "./auto-update";
import { StackUpdateRunner } from "./stack-update-runner";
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
  const runner = new StackUpdateRunner(home, script);
  return { home, script, runner, auto: new AutoUpdater(home, runner, () => new Date(), () => busy) };
};

describe("AutoUpdater", () => {
  test("default on, 30 min", () => {
    expect(mk(plan()).auto.status()).toMatchObject({ enabled: true, intervalMinutes: 30 });
  });

  test("idle and behind: runs the same update path without confirming tasks", async () => {
    const { auto, script, runner } = mk(plan());
    expect(await auto.tick()).toBe("started");
    for (let i = 0; i < 100 && runner.running; i += 1) await Bun.sleep(5);
    expect(script.applied).toEqual([{ confirmRunningTasks: false }]);
    expect(auto.status().behind).toBe(24);
  });

  test("running tasks: skipped and audited", async () => {
    const { auto, script } = mk(plan({ runningTasks: [{ name: "t1", kind: "job", startedAt: null }] }));
    expect(await auto.tick()).toBe("skipped");
    expect(script.applied).toHaveLength(0);
    expect(auto.status().audit[0]?.reason).toContain("task");
  });

  test("rollout owner busy: skipped", async () => {
    const { auto, script } = mk(plan(), "node agent-sandbox/release-train is running");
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
    expect(await auto.tick()).toBe("skipped");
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
