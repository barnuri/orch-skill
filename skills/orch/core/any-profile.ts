// Any-profile routing engine. Pure and portable: no I/O, no Bun or Node APIs, no clock (callers pass `nowMs`).
// Modes: "any-profile" = best quality with quota; "any-profile-cheapest" = cost, then quota consumption;
// "any-profile-efficient" = quality, speed and quota balance. Unknown quota is never treated as verified.

export const ANY_PROFILE_MODES = ["any-profile", "any-profile-cheapest", "any-profile-efficient"] as const;
export type AnyProfileMode = (typeof ANY_PROFILE_MODES)[number];

export type QuotaState =
  | { kind: "ok"; usedPct: number }
  | { kind: "exhausted"; resetAtMs: number | null }
  | { kind: "unknown" };

export interface AnyProfileCandidate {
  name: string;
  harness: string;
  model: string;
  enabled: boolean;
  quality: "best" | "standard" | string;
  speed: "fast" | "balanced" | "slow" | string;
  cost: "free" | "low" | "subscription" | "metered" | "high" | string;
  /** Dedupe key: candidates with the same route are one option. Default `harness/model`. */
  route?: string;
  /** Data policy tags this profile satisfies. */
  dataPolicy?: string[];
  capabilities?: string[];
  /** false or a reason string when the harness or auth is unavailable. */
  available: true | false | string;
  quota: QuotaState;
}

export interface AnyProfileRequest {
  mode: AnyProfileMode;
  candidates: AnyProfileCandidate[];
  /** Required data policy tag, if any. */
  policy?: string;
  requiredCapabilities?: string[];
  /** Routes already tried or failed in earlier rounds. */
  triedRoutes?: string[];
  round?: number;
  maxRounds?: number;
  /** Quota percent at or above which a verified candidate counts as exhausted. Default 95. */
  quotaCeilingPct?: number;
  nowMs?: number;
  /** Profile pinned by the user. Honoured outside Sandbox, ignored in Sandbox. */
  explicitProfile?: string | null;
  sandbox?: boolean;
}

export type RejectReason =
  | "disabled" | "policy" | "capability" | "unavailable" | "quota-exhausted"
  | "quota-unknown" | "duplicate-route" | "already-tried";

export interface Rejection { name: string; reason: RejectReason; detail: string; }

export type AnyProfileAction =
  | { action: "dispatch"; profile: string; route: string; verified: boolean }
  | { action: "wait-quota"; waitUntilMs: number | null; profiles: string[] }
  | { action: "unavailable" }
  | { action: "rounds-exhausted" };

export interface AnyProfileDecision {
  mode: AnyProfileMode;
  round: number;
  next: AnyProfileAction;
  reasons: string[];
  rejected: Rejection[];
  /** Eligible profiles in preference order. */
  ranked: string[];
}

const QUALITY: Record<string, number> = { best: 2, standard: 1 };
const SPEED: Record<string, number> = { fast: 2, balanced: 1, slow: 0 };
const COST: Record<string, number> = { free: 0, low: 1, subscription: 2, metered: 3, high: 4 };

export const isAnyProfileMode = (v: unknown): v is AnyProfileMode =>
  typeof v === "string" && (ANY_PROFILE_MODES as readonly string[]).includes(v);

export const routeOf = (c: AnyProfileCandidate): string => c.route ?? `${c.harness}/${c.model}`;

const usedOf = (c: AnyProfileCandidate): number => (c.quota.kind === "ok" ? c.quota.usedPct : 100);
const rank = (t: Record<string, number>, k: string, d: number): number => t[k] ?? d;

/** Lower tuple sorts first. Name is the last key, so the order is deterministic. */
function sortKey(mode: AnyProfileMode, c: AnyProfileCandidate): (number | string)[] {
  const q = -rank(QUALITY, c.quality, 0);
  const s = -rank(SPEED, c.speed, 0);
  const cost = rank(COST, c.cost, 5);
  const used = usedOf(c);
  const verifiedFirst = c.quota.kind === "ok" ? 0 : 1;
  if (mode === "any-profile") return [verifiedFirst, q, used, s, cost, c.name];
  if (mode === "any-profile-cheapest") return [verifiedFirst, cost, used, q, s, c.name];
  // efficient: quality + speed balance, minus a quota-headroom penalty
  const score = q + s + used / 50;
  return [verifiedFirst, score, cost, c.name];
}

function cmp(a: (number | string)[], b: (number | string)[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return 0;
}

export function routeAnyProfile(req: AnyProfileRequest): AnyProfileDecision {
  const round = req.round ?? 1;
  const maxRounds = req.maxRounds ?? 3;
  const ceiling = req.quotaCeilingPct ?? 95;
  const tried = new Set(req.triedRoutes ?? []);
  const rejected: Rejection[] = [];
  const reasons: string[] = [];
  const base = { mode: req.mode, round };
  const reject = (c: AnyProfileCandidate, reason: RejectReason, detail: string) =>
    rejected.push({ name: c.name, reason, detail });

  const pinned = req.explicitProfile;
  if (pinned && !req.sandbox) {
    const c = req.candidates.find((x) => x.name === pinned);
    reasons.push(`explicit profile ${pinned} kept outside sandbox`);
    return {
      ...base, rejected, ranked: c ? [c.name] : [], reasons,
      next: c ? { action: "dispatch", profile: c.name, route: routeOf(c), verified: c.quota.kind === "ok" } : { action: "unavailable" },
    };
  }
  if (round > maxRounds) {
    return { ...base, next: { action: "rounds-exhausted" }, reasons: [`round ${round} exceeds max ${maxRounds}`], rejected, ranked: [] };
  }

  const need = req.requiredCapabilities ?? [];
  const eligible: AnyProfileCandidate[] = [];
  const waiting: AnyProfileCandidate[] = [];
  const sorted = [...req.candidates].sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const c of sorted) {
    const route = routeOf(c);
    if (!c.enabled) { reject(c, "disabled", "profile disabled"); continue; }
    if (req.policy && !(c.dataPolicy ?? []).includes(req.policy)) { reject(c, "policy", `lacks policy ${req.policy}`); continue; }
    const missing = need.filter((n) => !(c.capabilities ?? []).includes(n));
    if (missing.length) { reject(c, "capability", `missing ${missing.join(",")}`); continue; }
    if (c.available !== true) { reject(c, "unavailable", typeof c.available === "string" ? c.available : "unavailable"); continue; }
    if (tried.has(route)) { reject(c, "already-tried", route); continue; }
    const exhausted = c.quota.kind === "exhausted" || (c.quota.kind === "ok" && c.quota.usedPct >= ceiling);
    if (exhausted) { reject(c, "quota-exhausted", "quota exhausted"); waiting.push(c); continue; }
    eligible.push(c);
  }
  // quota-unknown stays eligible (ranked after verified ones) but is reported as not verified
  // rank feasible routes first, then dedupe: the best-ranked alias of a route wins
  const sortedAll = eligible
    .map((c) => ({ c, k: sortKey(req.mode, c) }))
    .sort((a, b) => cmp(a.k, b.k))
    .map((x) => x.c);
  const seen = new Set<string>();
  const ranked: AnyProfileCandidate[] = [];
  for (const c of sortedAll) {
    const route = routeOf(c);
    if (seen.has(route)) { reject(c, "duplicate-route", route); continue; }
    seen.add(route);
    ranked.push(c);
    if (c.quota.kind === "unknown") reject(c, "quota-unknown", "quota not verified; ranked last");
  }
  // an exhausted alias of a route that has a usable alias is not a wait option
  const waitSeen = new Set<string>();
  const waitingUniq = [...waiting].sort((a, b) => {
    const ra = a.quota.kind === "exhausted" ? a.quota.resetAtMs ?? Infinity : Infinity;
    const rb = b.quota.kind === "exhausted" ? b.quota.resetAtMs ?? Infinity : Infinity;
    return ra !== rb ? ra - rb : a.name < b.name ? -1 : 1;
  }).filter((c) => {
    const r = routeOf(c);
    if (seen.has(r) || waitSeen.has(r)) return false;
    waitSeen.add(r);
    return true;
  });

  if (ranked.length) {
    const top = ranked[0]!;
    const verified = top.quota.kind === "ok";
    reasons.push(`${req.mode}: ${top.name} ranked first of ${ranked.length}`);
    if (!verified) reasons.push("quota not verified");
    return { ...base, rejected, reasons, ranked: ranked.map((c) => c.name), next: { action: "dispatch", profile: top.name, route: routeOf(top), verified } };
  }
  if (waitingUniq.length) {
    const resets = waitingUniq.map((c) => (c.quota.kind === "exhausted" ? c.quota.resetAtMs : null));
    const known = resets.filter((r): r is number => r !== null);
    const waitUntilMs = known.length ? Math.min(...known) : null;
    reasons.push("every usable route is out of quota: wait, not unavailable");
    return { ...base, rejected, reasons, ranked: [], next: { action: "wait-quota", waitUntilMs, profiles: waitingUniq.map((c) => c.name) } };
  }
  reasons.push("no profile passes policy, capability and availability");
  return { ...base, rejected, reasons, ranked: [], next: { action: "unavailable" } };
}

/*
Integration example (Orch or Sandbox):
  const d = routeAnyProfile({ mode: "any-profile", candidates, policy: "internal", triedRoutes: failed, round });
  switch (d.next.action) {
    case "dispatch": run(d.next.profile); break;       // on failure, add d.next.route to triedRoutes, round + 1
    case "wait-quota": sleepUntil(d.next.waitUntilMs); break;
    case "unavailable": case "rounds-exhausted": fail(d.reasons); break;
  }
*/
