import { describe, expect, test } from "bun:test";
import { failingChecks, readDispatcherReport, type DispatcherStatus } from "./dispatcher-status";

const ready = (metrics: Record<string, unknown>, health: DispatcherStatus["health"] = "ok"): DispatcherStatus => ({ state: "ready", message: "ok", health, checkedAt: null, metrics, refetch: () => {} });

describe("readDispatcherReport", () => {
  test("reads reported fields and treats the rest as not reported", () => {
    const report = readDispatcherReport({ queue: { queued: 1, failed: 2 }, workers: 1, pull_requests: [], image: "", updater: { state: "idle" }, egress: { mode: "allowlist", blockedRanges: ["10.0.0.0/8"] } });
    expect(report.queue).toEqual({ queued: 1, failed: 2 });
    expect(report.pullRequests).toBe(0);
    expect(report.image).toBeNull();
    expect(report.updater).toBe("idle");
    expect(report.egress?.blockedRanges).toEqual(["10.0.0.0/8"]);
    expect(readDispatcherReport({}).egress).toBeNull();
  });
});

describe("failingChecks", () => {
  test("a healthy dispatcher has none, a GitHub token that cannot be verified is not a failure", () => {
    expect(failingChecks(ready({ services: { dispatcher: "ok" }, pat_valid: false, github: { account: "barnuri", permissions: { issues: "none" } } }))).toEqual([]);
  });
  test("real failures carry a name and a fix", () => {
    const checks = failingChecks(ready({ services: { intake: "down" }, updater: { state: "failed" }, volumes: [{ name: "data", usedPercent: 95 }] }, "error"));
    expect(checks.map((check) => check.name)).toEqual(["Dispatcher health", "Service intake", "Updater", "Volume data"]);
    expect(checks.every((check) => check.fix !== "")).toBe(true);
  });
});
