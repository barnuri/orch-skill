import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeAnyProfile, type AnyProfileCandidate } from "./any-profile.ts";

process.env.HARNESS_ORCH_HOME = mkdtempSync(join(tmpdir(), "any-profile-"));
const mk = (name: string, o: Partial<AnyProfileCandidate> = {}): AnyProfileCandidate => ({
  name, harness: "h-" + name, model: "m", enabled: true, quality: "standard", speed: "balanced", cost: "subscription",
  available: true, quota: { kind: "ok", usedPct: 10 }, ...o,
});

describe("any-profile", () => {
  test("default prefers best quality", () => {
    const d = routeAnyProfile({ mode: "any-profile", candidates: [mk("a"), mk("b", { quality: "best", cost: "high" })] });
    expect(d.next).toMatchObject({ action: "dispatch", profile: "b" });
  });
  test("cheapest prefers cost then lower quota use", () => {
    const d = routeAnyProfile({ mode: "any-profile-cheapest", candidates: [mk("a", { cost: "free", quota: { kind: "ok", usedPct: 50 } }), mk("b", { cost: "free", quota: { kind: "ok", usedPct: 5 } }), mk("c", { quality: "best", cost: "high" })] });
    expect(d.ranked).toEqual(["b", "a", "c"]);
  });
  test("efficient balances quality and speed", () => {
    const d = routeAnyProfile({ mode: "any-profile-efficient", candidates: [mk("slowbest", { quality: "best", speed: "slow" }), mk("fastbest", { quality: "best", speed: "fast" }), mk("fast", { speed: "fast" })] });
    expect(d.ranked[0]).toBe("fastbest");
  });
  test("unknown quota ranks last and is flagged unverified", () => {
    const d = routeAnyProfile({ mode: "any-profile", candidates: [mk("u", { quality: "best", quota: { kind: "unknown" } }), mk("v")] });
    expect(d.next).toMatchObject({ profile: "v", verified: true });
    const only = routeAnyProfile({ mode: "any-profile", candidates: [mk("u", { quota: { kind: "unknown" } })] });
    expect(only.next).toMatchObject({ action: "dispatch", verified: false });
  });
  test("quota wait differs from unavailable", () => {
    const w = routeAnyProfile({ mode: "any-profile", candidates: [mk("a", { quota: { kind: "exhausted", resetAtMs: 5 } }), mk("b", { quota: { kind: "ok", usedPct: 99 } })] });
    expect(w.next).toMatchObject({ action: "wait-quota", profiles: ["a", "b"] });
    const u = routeAnyProfile({ mode: "any-profile", candidates: [mk("a", { available: "no auth" })] });
    expect(u.next.action).toBe("unavailable");
  });
  test("filters policy, capability, disabled; dedupes routes; skips tried", () => {
    const d = routeAnyProfile({
      mode: "any-profile", policy: "p", requiredCapabilities: ["x"], triedRoutes: ["t/m"],
      candidates: [mk("a", { dataPolicy: ["p"], capabilities: ["x"], route: "r" }), mk("a2", { dataPolicy: ["p"], capabilities: ["x"], route: "r" }),
        mk("b"), mk("c", { dataPolicy: ["p"], capabilities: ["x"], enabled: false }), mk("t", { harness: "t", dataPolicy: ["p"], capabilities: ["x"] })],
    });
    expect(d.ranked).toEqual(["a"]);
    expect(d.rejected.map((r) => r.reason).sort()).toEqual(["already-tried", "disabled", "duplicate-route", "policy"]);
  });
  test("bounded rounds and deterministic output", () => {
    const req = { mode: "any-profile" as const, candidates: [mk("b"), mk("a")] };
    expect(routeAnyProfile({ ...req, round: 4 }).next.action).toBe("rounds-exhausted");
    expect(routeAnyProfile(req)).toEqual(routeAnyProfile({ ...req, candidates: [...req.candidates].reverse() }));
  });
  test("explicit profile kept outside sandbox only", () => {
    const req = { mode: "any-profile" as const, explicitProfile: "a", candidates: [mk("a"), mk("b", { quality: "best" })] };
    expect(routeAnyProfile(req).next).toMatchObject({ profile: "a" });
    expect(routeAnyProfile({ ...req, sandbox: true }).next).toMatchObject({ profile: "b" });
  });
  test("exhausted first alias does not block a ready duplicate route", () => {
    const d = routeAnyProfile({ mode: "any-profile", candidates: [
      mk("a", { harness: "h", quota: { kind: "exhausted", resetAtMs: 5 } }), mk("b", { harness: "h" })] });
    expect(d.next).toMatchObject({ action: "dispatch", profile: "b", verified: true });
  });
  test("unknown first alias does not beat a verified alias of the same route", () => {
    const d = routeAnyProfile({ mode: "any-profile", candidates: [
      mk("a", { harness: "h", quota: { kind: "unknown" } }), mk("b", { harness: "h" })] });
    expect(d.next).toMatchObject({ profile: "b", verified: true });
    expect(d.ranked).toEqual(["b"]);
  });
  test("same-route duplicates collapse to one ranked option", () => {
    const d = routeAnyProfile({ mode: "any-profile", candidates: [mk("a", { harness: "h" }), mk("b", { harness: "h" })] });
    expect(d.ranked).toEqual(["a"]);
    expect(d.rejected.map((r) => r.reason)).toEqual(["duplicate-route"]);
  });
  test("wait uses earliest known reset when others are unknown", () => {
    const ex = (r: number | null) => ({ kind: "exhausted" as const, resetAtMs: r });
    const d = routeAnyProfile({ mode: "any-profile", candidates: [mk("a", { quota: ex(null) }), mk("b", { quota: ex(9) }), mk("c", { quota: ex(4) })] });
    expect(d.next).toMatchObject({ action: "wait-quota", waitUntilMs: 4 });
  });
});
