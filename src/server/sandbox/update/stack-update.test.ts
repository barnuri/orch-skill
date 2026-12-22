import { hostname } from "node:os";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ownerPaths } from "./owner-paths";

import type { StackPlan } from "../../../shared/dto/sandbox-update";
import { startTestServer } from "../../test-support/test-server";
import { StackUpdateRunner, UpdateBusyError } from "./stack-update-runner";
import type { ApplyArgs, ScriptEvent, ScriptResult, StackScript } from "./stack-script";

const PLAN: StackPlan = {
  checkedAt: "2026-12-14T10:00:00Z",
  rows: [{ id: "dispatcher", label: "Dispatcher", repo: "barnuri/agent-sandbox", runningRef: "gapold2-6655f0e", runningSha: "6655f0e", masterSha: "df5f77e", state: "behind", missing: [{ sha: "df5f77e", subject: "fix", author: "a", date: "2026-12-13", url: "https://x/1" }], missingTotal: 1, note: null }],
  toBuild: ["dispatcher"],
  runningTasks: [],
};

class FakeScript implements StackScript {
  result: ScriptResult | null = { ok: true, message: "Updated.", stage: null, fix: null, rolledBack: false, applied: [{ id: "dispatcher", tag: "sha-df5f77e" }] };
  gate: Promise<void> = Promise.resolve();
  seen: ApplyArgs[] = [];
  async plan(): Promise<StackPlan> {
    return PLAN;
  }
  async apply(args: ApplyArgs, onEvent: (e: ScriptEvent) => void) {
    this.seen.push(args);
    onEvent({ event: "step", message: "build" });
    await this.gate;
    if (this.result !== null) onEvent({ event: "result", result: this.result });
    return { code: this.result?.ok ? 0 : 1, stderr: "" };
  }
}

const settle = async (r: StackUpdateRunner) => {
  for (let i = 0; i < 200 && r.running; i += 1) await Bun.sleep(10);
};
function isolatedRunner(home: string, script: StackScript): StackUpdateRunner {
  return new StackUpdateRunner(home, script, undefined, ownerPaths(home, "linux"));
}

const mk = () => {
  const script = new FakeScript();
  return { script, runner: isolatedRunner(mkdtempSync(join(tmpdir(), "orch-upd-")), script) };
};

describe("StackUpdateRunner", () => {
  test("Windows homes share only the rollout lock", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "common-")));
    const common = join(root, "machine", "sandbox-update", "owner.lock");
    const script = new FakeScript();
    const runner = (home: string): StackUpdateRunner => new StackUpdateRunner(home, script, undefined, ownerPaths(home, "win32", common, root));
    const first = runner(join(root, "service"));
    const second = runner(join(root, "user"));
    first.start({ confirmRunningTasks: false });
    expect(second.ownerState().state).toBe("live");
    expect(() => second.start({ confirmRunningTasks: false })).toThrow(UpdateBusyError);
    await settle(first);
    expect(second.ownerState().state).toBe("free");
    expect(second.status().history).toHaveLength(0);
    expect(existsSync(join(root, "service", "sandbox-update", "state.json"))).toBe(true);
    expect(existsSync(join(dirname(common), "state.json"))).toBe(false);
  });
  test("a good update ends done and lands in the history", async () => {
    const { runner } = mk();
    runner.start({ confirmRunningTasks: false });
    await settle(runner);
    const s = runner.status();
    expect(s.state).toBe("done");
    expect(s.history[0]?.applied).toEqual([{ id: "dispatcher", tag: "sha-df5f77e" }]);
  });

  test("a bad image rolls back and records a failed history entry", async () => {
    const { runner, script } = mk();
    script.result = { ok: false, message: "Bad image sha-bad failed readiness. The previous release was restored.", stage: "rollback", fix: "Replace the bad image with a verified immutable tag.", rolledBack: true, applied: [] };
    runner.start({ confirmRunningTasks: false });
    await settle(runner);
    const s = runner.status();
    expect(s.state).toBe("failed");
    expect(s.rolledBack).toBe(true);
    expect(s.stage).toBe("rollback");
    expect(s.message).toContain("Bad image sha-bad");
    expect(s.history[0]).toMatchObject({ ok: false, rolledBack: true, applied: [] });
  });

  test("the running-task guard gives blocked and no history entry", async () => {
    const { runner, script } = mk();
    script.result = { ok: false, message: "1 task runs.", stage: "guard", fix: "Confirm.", rolledBack: false, applied: [] };
    runner.start({ confirmRunningTasks: false });
    await settle(runner);
    expect(runner.status().state).toBe("blocked");
    expect(runner.status().history).toEqual([]);
  });

  test("confirmRunningTasks reaches the script, and a second start while running is busy", async () => {
    const { runner, script } = mk();
    let open!: () => void;
    script.gate = new Promise((r) => (open = r));
    runner.start({ confirmRunningTasks: true });
    expect(() => runner.start({ confirmRunningTasks: false })).toThrow(UpdateBusyError);
    open();
    await settle(runner);
    expect(script.seen[0]?.confirmRunningTasks).toBe(true);
  });

  test("one live process owns the update, and stale owner state is taken over", async () => {
    const home = mkdtempSync(join(tmpdir(), "orch-upd-owner-"));
    const script = new FakeScript();
    const runner = isolatedRunner(home, script);
    const dir = join(home, "sandbox-update");
    mkdirSync(dir, { recursive: true });
    const first = runner.start({ confirmRunningTasks: false });
    expect(first.state).toBe("running");
    expect(() => isolatedRunner(home, script).start({ confirmRunningTasks: false })).toThrow("Another orch process");
    await settle(runner);
    writeFileSync(join(dir, "owner.lock"), JSON.stringify({ pid: 999999999, id: "dead" }));
    expect(() => isolatedRunner(home, script).start({ confirmRunningTasks: false })).toThrow("Another orch process");
    writeFileSync(join(dir, "owner.lock"), JSON.stringify({ pid: 999999999, id: "dead", host: hostname() }));
    const stale = isolatedRunner(home, script);
    expect(stale.start({ confirmRunningTasks: false }).state).toBe("running");
    await settle(stale);
  });

  test("no result line is a failure", async () => {
    const { runner, script } = mk();
    script.result = null;
    runner.start({ confirmRunningTasks: false });
    await settle(runner);
    expect(runner.status().state).toBe("failed");
  });

  test("a restart during a run shows failed", async () => {
    const { runner, script } = mk();
    script.gate = new Promise(() => {});
    runner.start({ confirmRunningTasks: false });
    const home = dirname((runner as unknown as { dir: string }).dir);
    expect(isolatedRunner(home, script).status().state).toBe("failed");
  });
});

describe("/api/sandbox/update routes", () => {
  const script = new FakeScript();
  const runner = isolatedRunner(mkdtempSync(join(tmpdir(), "orch-upd-r-")), script);
  let owner: ReturnType<typeof startTestServer>;
  let guest: ReturnType<typeof startTestServer>;
  beforeAll(() => {
    owner = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true }, sandboxUpdater: runner });
    guest = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => false }, sandboxUpdater: runner });
  });
  afterAll(() => {
    owner.stop();
    guest.stop();
  });
  const post = (s: typeof owner) => s.api("/api/sandbox/update", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });

  test("a non-owner gets 404 on both routes", async () => {
    expect((await guest.api("/api/sandbox/update/status")).status).toBe(404);
    expect((await post(guest)).status).toBe(404);
    expect(runner.status().state).not.toBe("running");
  });

  test("the owner reads the status and starts an update", async () => {
    const res = await owner.api("/api/sandbox/update/status");
    expect(res.status).toBe(200);
    expect((await res.json()).supported).toBe(true);
    expect((await post(owner)).status).toBe(202);
    await settle(runner);
    expect(runner.status().state).toBe("done");
  });
});

describe("refreshPlan sharing", () => {
  test("concurrent refreshes run one plan script", async () => {
    let calls = 0;
    const script = { plan: async () => { calls += 1; await Bun.sleep(20); return { checkedAt: "t", rows: [], toBuild: [], runningTasks: [] }; }, apply: async () => ({ code: 0, stderr: "" }) };
    const runner = isolatedRunner(mkdtempSync(join(tmpdir(), "share-")), script as never);
    await Promise.all([runner.refreshPlan(), runner.refreshPlan(), runner.refreshPlan()]);
    expect(calls).toBe(1);
    await runner.refreshPlan();
    expect(calls).toBe(2);
  });
});

describe("refreshPlan concurrency", () => {
  test("a fresh refresh during a read waits and then reads again; plain callers share", async () => {
    const script = new FakeScript();
    let reads = 0;
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    (script as unknown as { plan: () => Promise<never> }).plan = async () => { reads += 1; if (reads === 1) await gate; return { checkedAt: `r${reads}`, rows: [], toBuild: [], runningTasks: [] } as never; };
    const home = mkdtempSync(join(tmpdir(), "orch-su-"));
    const runner = isolatedRunner(home, script);
    const a = runner.refreshPlan();
    const b = runner.refreshPlan();
    const c = runner.refreshPlan(true);
    release();
    await Promise.all([a, b, c]);
    expect(reads).toBe(2);
    expect(runner.status().plan?.checkedAt).toBe("r2");
  });
});
