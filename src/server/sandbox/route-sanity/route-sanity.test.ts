import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { comboId, type RouteCandidate, sanitizeReason } from "../../../shared/route-sanity";
import { RouteSanityBusyError, RouteSanityInputError, RouteSanityService, type Probe } from "./route-sanity-service";

const mk = (model: string, over: Partial<RouteCandidate> = {}): RouteCandidate => ({
  host: "h",
  route: "hub",
  provider: "groq",
  harness: "opencode",
  model,
  free: true,
  unavailableReason: null,
  ...over,
});
const A = mk("a");
const B = mk("b");
const PAID = mk("p", { free: false, unavailableReason: "paid" });
const NOKEY = mk("n", { unavailableReason: "no key configured" });
const ID = { a: comboId(A), b: comboId(B), p: comboId(PAID), n: comboId(NOKEY) };

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "rs-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const svc = (probe: Probe, concurrency = 2) =>
  new RouteSanityService({
    home,
    discover: () => [A, B, PAID, NOKEY],
    probe,
    concurrency,
    now: () => 1_700_000_000_000,
  });
const ok: Probe = async (c) => ({ actualModel: c.model, toolUseOk: true });

describe("route sanity", () => {
  test("lists unavailable combos with reasons and Never", async () => {
    const rows = await svc(ok).list();
    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.candidate.model === "n")?.candidate.unavailableReason).toBe("no key configured");
    expect(rows[0]?.state.lastVerifiedSuccess).toBeNull();
  });
  test("empty, unknown, paid and unavailable selections run nothing", async () => {
    let calls = 0;
    const s = svc(async (c) => {
      calls++;
      return ok(c, new AbortController().signal);
    });
    for (const bad of [[], undefined, ["zzz"], [ID.p], [ID.n], "all"])
      await expect(s.start(bad)).rejects.toThrow(RouteSanityInputError);
    await s.idle();
    expect(calls).toBe(0);
  });
  test("runs only the selected combos and previews the count", async () => {
    const seen: string[] = [];
    const s = svc(async (c, sig) => {
      seen.push(c.model);
      return ok(c, sig);
    });
    expect((await s.preview([ID.a, ID.a])).callCount).toBe(1);
    await s.start([ID.a]);
    await s.idle();
    expect(seen).toEqual(["a"]);
    const row = (await s.list()).find((r) => r.candidate.model === "a")?.state;
    expect(row?.lastVerifiedSuccess).toBe("2023-11-14T22:13:20.000Z");
    expect((await s.list()).find((r) => r.candidate.model === "b")?.state.latestAttempt).toBeNull();
  });
  test("later failure or cancellation keeps the last success", async () => {
    const s = svc(ok);
    await s.start([ID.a]);
    await s.idle();
    const bad = svc(async () => {
      throw new Error("boom Bearer abc123def456");
    });
    await bad.start([ID.a]);
    await bad.idle();
    let state = (await bad.list())[0]?.state;
    expect(state?.latestAttempt?.result).toBe("failed");
    expect(state?.latestAttempt?.reason).not.toContain("abc123");
    expect(state?.lastVerifiedSuccess).not.toBeNull();
    let release: () => void = () => {};
    const slow = svc(
      (_c, sig) =>
        new Promise((_r, rej) => {
          release = () => rej(new Error("x"));
          sig.addEventListener("abort", () => rej(new Error("aborted")));
        }),
    );
    await slow.start([ID.a]);
    expect(slow.cancel()).toBe(true);
    await slow.idle();
    release();
    state = (await slow.list())[0]?.state;
    expect(state?.latestAttempt?.result).toBe("cancelled");
    expect(state?.lastVerifiedSuccess).not.toBeNull();
  });
  test("fallback and unknown proof fail closed", async () => {
    const s = svc(async (c) => (c.model === "a" ? { actualModel: "other", toolUseOk: true } : null));
    await s.start([ID.a, ID.b]);
    await s.idle();
    const r = await s.list();
    expect(r[0]?.state.latestAttempt?.result).toBe("fallback");
    expect(r[1]?.state.latestAttempt?.result).toBe("unproven");
    expect(r[0]?.state.lastVerifiedSuccess).toBeNull();
  });
  test("duplicate run is refused and concurrency is bounded", async () => {
    let live = 0;
    let peak = 0;
    const s = svc(async (c) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((d) => setTimeout(d, 10));
      live--;
      return { actualModel: c.model, toolUseOk: true };
    }, 1);
    const first = s.start([ID.a, ID.b]);
    await expect(s.start([ID.a])).rejects.toThrow(RouteSanityBusyError);
    await first;
    await s.idle();
    expect(peak).toBe(1);
  });
  test("sanitizes secrets", () => {
    expect(sanitizeReason("key sk-abcdefghijk1 https://u:p@host")).not.toMatch(/abcdefghijk1|u:p@/);
  });
});

test("list returns a result that was recorded while discovery ran", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rs-order-"));
  let gate: Promise<void> | null = null;
  const s = new RouteSanityService({
    home: dir,
    discover: async () => {
      await gate;
      return [A];
    },
    probe: ok,
  });
  try {
    await s.start([ID.a]);
    let release = () => {};
    gate = new Promise<void>((resolve) => (release = resolve));
    const listing = s.list();
    await s.idle();
    release();
    expect((await listing)[0]?.state.latestAttempt?.result).toBe("success");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
