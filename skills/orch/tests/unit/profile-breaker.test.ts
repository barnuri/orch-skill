import { describe, expect, test } from "bun:test";
import { BREAKER_WINDOW_MINS, breakerRefusal, trippedProfiles } from "../../core/runs/profile-breaker.ts";
import { EARLY_END_ERROR, quickDeaths, type TimelineEvent } from "../../core/runs/quick-deaths.ts";
import { skipTripped, type Action } from "../../core/runs/idle-autopilot.ts";
import { autopilotConfig, builderProfile } from "../../core/commands/idle-autopilot.ts";

const T0 = Date.parse("2026-12-15T10:00:00Z");
const at = (secs: number) => new Date(T0 + secs * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

// One node per entry: running at `start`, then `to` after `life` seconds.
function run(deaths: Array<{ id: string; profile: string; start: number; life: number; to?: string; note?: string }>): { state: any; events: TimelineEvent[] } {
  const events: TimelineEvent[] = [];
  const nodes: any[] = [];
  for (const d of deaths) {
    events.push({ at: at(d.start), kind: "status", node: d.id, from: "waiting", to: "running", line: events.length + 1 });
    events.push({ at: at(d.start + d.life), kind: "status", node: d.id, from: "running", to: d.to ?? "error", note: d.note ?? `boom ${d.id}\nsecond line`, line: events.length + 1 });
    nodes.push({ id: d.id, profile: d.profile, status: d.to ?? "error", finished: at(d.start + d.life) });
  }
  return { state: { nodes }, events };
}

const now = T0 + 10 * 60_000;

describe("profile breaker", () => {
  test("trips at 3 quick deaths on one profile, with node ids and the newest error's first line", () => {
    const { state, events } = run([
      { id: "a", profile: "bad", start: 0, life: 10 },
      { id: "b", profile: "bad", start: 60, life: 20, to: "stopped" },
      { id: "c", profile: "bad", start: 120, life: 5, note: `${EARLY_END_ERROR}` },
      { id: "d", profile: "good", start: 0, life: 30 },
    ]);
    const trip = trippedProfiles(state, events, now).get("bad")!;
    expect(trip).toEqual({ profile: "bad", count: 3, nodes: ["a", "b", "c"], error: EARLY_END_ERROR });
    expect(trippedProfiles(state, events, now).has("good")).toBe(false);
    const msg = breakerRefusal(state, events, "bad", now)!;
    expect(msg).toContain("profile bad");
    expect(msg).toContain("3 nodes");
    expect(msg).toContain("a, b, c");
    expect(msg).toContain("pass --force to dispatch anyway or pick another profile");
  });

  test("does not trip at 2, nor on slow deaths", () => {
    const { state, events } = run([
      { id: "a", profile: "bad", start: 0, life: 10 },
      { id: "b", profile: "bad", start: 60, life: 20 },
      { id: "c", profile: "bad", start: 120, life: 600 },
    ]);
    expect(trippedProfiles(state, events, now).size).toBe(0);
    expect(breakerRefusal(state, events, "bad", now)).toBeNull();
  });

  test("a node that finished done on the profile after the deaths resets the breaker", () => {
    const { state, events } = run([
      { id: "a", profile: "bad", start: 0, life: 10 },
      { id: "b", profile: "bad", start: 60, life: 20 },
      { id: "c", profile: "bad", start: 120, life: 5 },
    ]);
    expect(breakerRefusal(state, events, "bad", now)).not.toBeNull();
    events.push({ at: at(300), kind: "status", node: "a", from: "running", to: "done", line: events.length + 1 });
    expect(breakerRefusal(state, events, "bad", now)).toBeNull();
    // A later burst of deaths trips it again.
    const later = run([
      { id: "x", profile: "bad", start: 400, life: 10 },
      { id: "y", profile: "bad", start: 420, life: 10 },
      { id: "z", profile: "bad", start: 440, life: 10 },
    ]);
    const merged = { nodes: [...state.nodes, ...later.state.nodes] };
    const all = [...events, ...later.events.map((e, i) => ({ ...e, line: events.length + i + 1 }))];
    expect(trippedProfiles(merged, all, now).get("bad")?.nodes).toEqual(["x", "y", "z"]);
  });

  test("deaths older than the window expire", () => {
    const { state, events } = run([
      { id: "a", profile: "bad", start: 0, life: 10 },
      { id: "b", profile: "bad", start: 60, life: 20 },
      { id: "c", profile: "bad", start: 120, life: 5 },
    ]);
    expect(breakerRefusal(state, events, "bad", T0 + (BREAKER_WINDOW_MINS - 1) * 60_000)).not.toBeNull();
    expect(breakerRefusal(state, events, "bad", T0 + (BREAKER_WINDOW_MINS + 1) * 60_000)).toBeNull();
  });

  test("--force bypasses a tripped profile", () => {
    const { state, events } = run(["a", "b", "c"].map((id, i) => ({ id, profile: "bad", start: i * 60, life: 10 })));
    expect(breakerRefusal(state, events, "bad", now)).not.toBeNull();
    expect(breakerRefusal(state, events, "bad", now, true)).toBeNull();
  });

  test("a retried node counts its death on the attempt's own profile", () => {
    const { state, events } = run(["a", "b", "c"].map((id, i) => ({ id, profile: "bad", start: i * 60, life: 10 })));
    const c = state.nodes[2];
    state.nodes[2] = { id: "c", profile: "other", status: "waiting", finished: null, attempts: [{ profile: c.profile, finished: c.finished, error: "x" }] };
    expect(quickDeaths(state, events).find((d) => d.node === "c")!.profile).toBe("bad");
    expect(trippedProfiles(state, events, now).has("bad")).toBe(true);
  });
});

describe("idle autopilot skips a tripped profile", () => {
  const doc = { profiles: { bad: { harness: "opencode", model: "m1" }, good: { harness: "opencode", model: "m2" } }, settings: { builder_profile: "bad" } };

  test("builder and config fall to the next runnable profile", () => {
    const tripped = new Set(["bad"]);
    expect(builderProfile({ nodes: [] }, doc)).toBe("bad");
    expect(builderProfile({ nodes: [] }, doc, [], tripped)).toBe("");
    const run = { nodes: [{ id: "impl", status: "done", profile: "good" }] };
    expect(builderProfile(run, doc, ["impl"], tripped)).toBe("good");
    const cfg = autopilotConfig(run, doc, tripped);
    expect(cfg.profiles).toEqual(["good"]);
    expect(cfg.verifyProfile).toBe("good");
  });

  test("actions on a tripped or empty profile become queue actions", () => {
    const actions: Action[] = [
      { kind: "fix", node: "fix-a-a1", reqs: ["R1"], profile: "bad", prompt: "p", attempt: 1 },
      { kind: "fix", node: "fix-b-a1", reqs: ["R2"], profile: "", prompt: "p", attempt: 1 },
      { kind: "fix", node: "fix-c-a1", reqs: ["R3"], profile: "good", prompt: "p", attempt: 1 },
      { kind: "verify", req: "R4", profile: "bad" },
      { kind: "rollout", node: "release-train-r2", reqs: ["R5"], profile: "bad", prompt: "p", lines: 1 },
    ];
    const out = skipTripped(actions, new Set(["bad"]));
    expect(out.map((a) => a.kind)).toEqual(["queue", "queue", "fix", "queue", "queue"]);
    expect(out[0]).toMatchObject({ kind: "queue", node: "fix-a-a1", reqs: ["R1"], reason: "profile bad is tripped by the profile breaker" });
    expect(out[3]).toMatchObject({ kind: "queue", node: "verify-R4", reqs: ["R4"] });
  });
});
