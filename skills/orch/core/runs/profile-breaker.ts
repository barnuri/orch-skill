// Per-run profile breaker: a profile whose nodes keep dying right after they start is broken for this run. When
// BREAKER_MIN_NODES nodes of the run died in under QUICK_DEATH_SECS on one profile within the last
// BREAKER_WINDOW_MINS, `node dispatch` and `node retry` refuse that profile (unless --force) and the idle autopilot
// skips it. Pure over the run state, its events and `now`; `loadTrippedProfiles` only reads the run's files.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { paths } from "../state/home.ts";
import { QUICK_DEATH_SECS, quickDeaths, type TimelineEvent } from "./quick-deaths.ts";

export const BREAKER_MIN_NODES = 3;
export const BREAKER_WINDOW_MINS = 60;

export interface BreakerTrip { profile: string; count: number; nodes: string[]; error: string }

export function parseRunEvents(text: string): TimelineEvent[] {
  const out: TimelineEvent[] = [];
  text.split("\n").forEach((l, i) => {
    if (!l.trim()) return;
    try { out.push({ ...JSON.parse(l), line: i + 1 }); } catch { /* a torn line is skipped */ }
  });
  return out;
}

/** Every tripped profile of the run at `nowMs`, by name. */
export function trippedProfiles(state: any, events: TimelineEvent[], nowMs: number): Map<string, BreakerTrip> {
  const since = nowMs - BREAKER_WINDOW_MINS * 60_000;
  const byProfile = new Map<string, { nodes: Set<string>; newest: { t: number; error: string } }>();
  for (const d of quickDeaths(state, events)) {
    const t = Date.parse(d.at);
    if (!d.profile || !(t >= since && t <= nowMs)) continue;
    const g = byProfile.get(d.profile) ?? { nodes: new Set<string>(), newest: { t: -Infinity, error: "" } };
    g.nodes.add(d.node);
    if (t >= g.newest.t) g.newest = { t, error: d.error };
    byProfile.set(d.profile, g);
  }
  const out = new Map<string, BreakerTrip>();
  for (const [profile, g] of byProfile) {
    if (g.nodes.size >= BREAKER_MIN_NODES) out.set(profile, { profile, count: g.nodes.size, nodes: [...g.nodes].sort(), error: g.newest.error });
  }
  return out;
}

export function breakerMessage(trip: BreakerTrip): string {
  return `profile ${trip.profile} is tripped: ${trip.count} nodes of this run died in under ${QUICK_DEATH_SECS} s in the last ${BREAKER_WINDOW_MINS} min (${trip.nodes.join(", ")}); newest error: ${trip.error || "none recorded"}; pass --force to dispatch anyway or pick another profile`;
}

/** The refusal for dispatching `profile`, or null when it may run. `force` always lets it through. */
export function breakerRefusal(state: any, events: TimelineEvent[], profile: string, nowMs: number, force = false): string | null {
  if (force || !profile) return null;
  const trip = trippedProfiles(state, events, nowMs).get(profile);
  return trip ? breakerMessage(trip) : null;
}

export async function loadRunEvents(home: string, runId: string): Promise<TimelineEvent[]> {
  const text = await readFile(join(paths.runs(home), runId, "events.jsonl"), "utf8").catch(() => "");
  return parseRunEvents(text);
}

export async function loadTrippedProfiles(home: string, runId: string, state: any, nowMs = Date.now()): Promise<Map<string, BreakerTrip>> {
  return trippedProfiles(state, await loadRunEvents(home, runId), nowMs);
}
