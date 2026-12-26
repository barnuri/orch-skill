// One pure description of why a waiting node waits: reason, owner, next check and one safe action.
// Covers temp holds, legacy `hold` strings, needs_user, dependency waits and after_all gates (implicit waits).
export interface WaitInfo {
  kind: string;
  reason: string;
  owner: string | null;
  /** Epoch ms of the next check, or null when nothing re-checks it. */
  next_check_ms: number | null;
  safe_action: string;
}

const SETTLED = ["done", "skipped", "covered"];

/** Returns null when the node is not waiting or is ready to start. */
export function waitInfoOf(run: { nodes: any[]; edges?: [string, string][] }, n: any, nowMs?: number): WaitInfo | null {
  if (n.status !== "waiting") return null;
  const h = n.temp_hold;
  if (h) {
    const expired = h.expired_at_ms !== undefined || (nowMs !== undefined && nowMs >= h.expires_at_ms);
    const safe = h.kind === "manual" ? "keep: only the owner releases it"
      : expired ? "run node-recovery check, then node unhold if the cause is gone"
        : "wait for the next check";
    return { kind: `temp_hold:${h.kind}`, reason: h.reason, owner: h.owner, next_check_ms: h.next_check_ms ?? null, safe_action: safe };
  }
  if ((n.needs_user ?? "") !== "") return { kind: "needs_user", reason: String(n.needs_user), owner: "user", next_check_ms: null, safe_action: "ask the user, then node update --clear-needs-user" };
  if ((n.hold ?? "") !== "") return { kind: "legacy_hold", reason: String(n.hold), owner: null, next_check_ms: null, safe_action: "keep: manual hold, release with node update --clear-hold" };
  const byId = new Map(run.nodes.map((x) => [x.id, x]));
  const open = (run.edges ?? []).filter((e) => e[1] === n.id && !SETTLED.includes(String(byId.get(e[0])?.status))).map((e) => e[0]);
  if (n.after_all === true) {
    for (const x of run.nodes) if (x.id !== n.id && x.after_all !== true && !SETTLED.includes(String(x.status))) open.push(x.id);
  }
  if (open.length > 0) return { kind: "dependency", reason: `waiting on ${[...new Set(open)].sort().join(",")}`, owner: null, next_check_ms: null, safe_action: "wait: starts when the listed nodes settle" };
  return null;
}
