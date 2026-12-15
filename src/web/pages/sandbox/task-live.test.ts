import { describe, expect, test } from "bun:test";
import type { SandboxTask } from "../../../shared/dto/sandbox";
import { isLive, liveTimeText, waitReason, wakeAt } from "./task-live";

const t = (over: Record<string, unknown>): SandboxTask => ({ id: "t", repo: "o/a", state: "queued", attempts: 0, ...over }) as SandboxTask;

describe("live work text", () => {
  test("only running, queued and waiting-quota are live", () => {
    expect(["running", "queued", "waiting-quota", "done", "failed", "pr-open"].map((state) => isLive(t({ state })))).toEqual([true, true, true, false, false, false]);
  });
  test("a waiting task shows its reason once, cut to one line", () => {
    const task = t({ state: "waiting-quota", sources: [{ kind: "waiting-quota", reason: `a\nb ${"x".repeat(300)}`, until: 1 }] });
    const reason = waitReason(task) ?? "";
    expect(reason.startsWith("a b x")).toBe(true);
    expect(reason.length).toBe(160);
    expect(wakeAt(task)).toBe(1);
    expect(waitReason(t({}))).toBeNull();
  });
  test("time text names the real state", () => {
    expect(liveTimeText(t({ state: "waiting-quota", updated: new Date().toISOString() }))).toStartWith("waiting for quota since");
    expect(liveTimeText(t({ state: "queued", updated: new Date().toISOString() }))).toStartWith("queued since");
    expect(liveTimeText(t({ state: "running", started: new Date(Date.now() - 52 * 60_000).toISOString() }))).toMatch(/^running 52m/);
    const future = Date.now() + 3_600_000;
    expect(liveTimeText(t({ state: "waiting-quota", sources: [{ kind: "waiting-quota", until: future }] }), Date.now())).toContain("wakes");
  });
});
