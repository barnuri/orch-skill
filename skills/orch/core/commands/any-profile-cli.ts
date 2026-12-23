// CLI glue for the any-profile engine: catalog candidates for `profile pick --role any-*`, and the pure stdin route.
import { profileAllowedFor } from "../../../../src/shared/profile-usage.ts";
import { ANY_PROFILE_MODES, isAnyProfileMode, routeAnyProfile, routeOf, type AnyProfileCandidate, type AnyProfileDecision, type AnyProfileMode, type AnyProfileRequest } from "../any-profile.ts";
import { harnessAvailable } from "../adapters/harness.ts";
import { claudeSubscriptionProfile, claudeUsedPct, copilotUsedPct, quotaGroup } from "../limits.ts";
import { effectiveHarness, freeOnly, modelIdResolve, profileEligible, profileIsFree, type Catalog } from "../adapters/routing.ts";

const RANK: Record<string, number> = { trivial: 0, small: 1, medium: 2, large: 3 };
const LOCAL = new Set(["local", "ollama", "lmstudio", "llamacpp"]);
const isLocal = (c: { harness: string; route?: string }) => LOCAL.has(c.harness) || c.route === "local";

/** Real quota and availability per profile name, read once. usedPct null = not verifiable. */
export type AnySnapshot = Record<string, { available: true | false | string; usedPct: number | null }>;

export async function readAnySnapshot(cat: Catalog): Promise<AnySnapshot> {
  const groups = new Map<string, number | null>();
  const snap: AnySnapshot = {};
  for (const [name, p] of Object.entries<any>(cat.profiles ?? {})) {
    const harness = effectiveHarness(cat, p);
    const ok = harnessAvailable(harness);
    const g = quotaGroup(name, cat as any);
    if (!groups.has(g)) groups.set(g, g === "copilot" ? await copilotUsedPct() : claudeSubscriptionProfile(p) ? await claudeUsedPct() : null);
    snap[name] = { available: ok === false ? `harness ${harness} not installed` : true, usedPct: groups.get(g) ?? null };
  }
  return snap;
}

export interface AnyPickOptions { mode: AnyProfileMode; complexity: string; policy: string; dataPolicy: string; exclude: string[]; profile: string; sandbox: boolean; snapshot?: AnySnapshot }
export type AnyPick = { ok: true; name: string; modelId: string | null; reason: string } | { ok: false; error: string };

export function anyProfileCandidates(cat: Catalog, o: AnyPickOptions): AnyProfileCandidate[] {
  const opts = { policy: o.policy === "free-only" || freeOnly(cat) ? "free-only" : "", dataPolicy: o.dataPolicy };
  const out: AnyProfileCandidate[] = [];
  for (const [name, p] of Object.entries<any>(cat.profiles ?? {})) {
    if (o.exclude.includes(name)) continue;
    const harness = effectiveHarness(cat, p);
    const band = (!p.min_complexity || (RANK[o.complexity] ?? 1) >= (RANK[p.min_complexity] ?? 0)) && (!p.max_complexity || (RANK[o.complexity] ?? 1) <= (RANK[p.max_complexity] ?? 3));
    const list = Array.isArray(cat.settings?.disabled_harnesses) ? (cat.settings!.disabled_harnesses as string[]) : [];
    const ok = p.enabled !== false && !list.includes(harness) && profileAllowedFor(cat, name, "runs") && band && profileEligible(p, opts);
    const c: AnyProfileCandidate = {
      name, harness, model: String(modelIdResolve(cat, name) ?? p.model ?? ""), enabled: ok,
      quality: p.quality ?? "standard", speed: p.speed ?? "balanced",
      cost: profileIsFree(p) ? "free" : String(p.cost ?? "subscription"),
      route: p.route ? `${p.route}/${harness}/${modelIdResolve(cat, name) ?? p.model ?? ""}` : undefined,
      dataPolicy: o.dataPolicy === "no-train" ? ["no-train"] : ["no-train", "may-train"],
      available: o.snapshot?.[name]?.available ?? true,
      quota: o.snapshot?.[name]?.usedPct != null ? { kind: "ok", usedPct: o.snapshot[name]!.usedPct! } : { kind: "unknown" },
    };
    out.push(c);
  }
  return o.sandbox ? out.filter((c) => c.cost === "free" && !isLocal(c)) : out;
}

export function anyProfilePick(cat: Catalog, o: AnyPickOptions): AnyPick {
  const req: AnyProfileRequest = {
    mode: o.mode, candidates: anyProfileCandidates(cat, o), explicitProfile: o.profile || null, sandbox: o.sandbox,
    policy: o.dataPolicy === "no-train" ? "no-train" : undefined,
  };
  const d = routeAnyProfile(req);
  if (d.next.action !== "dispatch") return { ok: false, error: `no profile available (${d.next.action})` };
  const name = d.next.profile;
  const reason = `role=${o.mode} complexity=${o.complexity}${o.policy ? ` policy=${o.policy}` : ""}${o.dataPolicy ? ` data_policy=${o.dataPolicy}` : ""}${o.sandbox ? " sandbox=free-only" : ""} verified=${d.next.verified}`;
  return { ok: true, name, modelId: modelIdResolve(cat, name), reason };
}

const REQ_KEYS = new Set(["mode", "candidates", "policy", "requiredCapabilities", "triedRoutes", "round", "maxRounds", "quotaCeilingPct", "nowMs", "explicitProfile", "sandbox"]);
const CAND_KEYS = new Set(["name", "harness", "model", "enabled", "quality", "speed", "cost", "route", "dataPolicy", "capabilities", "available", "quota"]);

export function anyProfileRouteStdin(text: string): { ok: true; decision: AnyProfileDecision } | { ok: false; error: string } {
  let v: any;
  try { v = JSON.parse(text); } catch { return { ok: false, error: "stdin is not valid JSON" }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false, error: "request must be an object" };
  for (const k of Object.keys(v)) if (!REQ_KEYS.has(k)) return { ok: false, error: `unknown request field ${k}` };
  if (!isAnyProfileMode(v.mode)) return { ok: false, error: `mode must be one of ${ANY_PROFILE_MODES.join(", ")}` };
  if (!Array.isArray(v.candidates)) return { ok: false, error: "candidates must be an array" };
  for (const c of v.candidates) {
    if (!c || typeof c !== "object") return { ok: false, error: "candidate must be an object" };
    for (const k of Object.keys(c)) if (!CAND_KEYS.has(k)) return { ok: false, error: `unknown candidate field ${k}` };
    for (const k of ["name", "harness", "model", "quality", "speed", "cost"]) if (typeof c[k] !== "string") return { ok: false, error: `candidate.${k} must be a string` };
    if (typeof c.enabled !== "boolean") return { ok: false, error: "candidate.enabled must be boolean" };
    if (!c.quota || !["ok", "exhausted", "unknown"].includes(c.quota.kind)) return { ok: false, error: "candidate.quota.kind invalid" };
    if (c.available !== undefined && typeof c.available !== "boolean" && typeof c.available !== "string") return { ok: false, error: "candidate.available invalid" };
    if (c.available === undefined) c.available = true;
  }
  const req = v as AnyProfileRequest;
  if (req.sandbox) req.candidates = req.candidates.filter((c) => c.cost === "free" && !isLocal(c));
  return { ok: true, decision: routeAnyProfile(req) };
}

/** Per-attempt resolution for a node whose profile is an any-profile role. Routes of earlier attempts are excluded: no repeat, no implicit paid or local fallback (the catalog's own gates decide who is a candidate). */
export function resolveAnyForAttempt(cat: Catalog, mode: AnyProfileMode, node: Record<string, any>, run: Record<string, any>, snapshot?: AnySnapshot): { ok: true; name: string } | { ok: false; error: string } {
  const o: AnyPickOptions = { mode, complexity: String(node.complexity || "medium"), policy: "", dataPolicy: [run.data_policy, node.data_policy].includes("no-train") ? "no-train" : "", exclude: [], profile: "", sandbox: run.sandbox === true || node.sandbox === true, snapshot };
  const cands = anyProfileCandidates(cat, o);
  const routeByName = new Map(cands.map((c) => [c.name, routeOf(c)]));
  const tried = ((node.attempts ?? []) as any[]).map((a) => routeByName.get(String(a.profile ?? ""))).filter((r): r is string => !!r);
  const d = routeAnyProfile({ mode, candidates: cands, triedRoutes: tried, policy: o.dataPolicy || undefined, round: tried.length + 1, maxRounds: Math.max(3, cands.length) });
  return d.next.action === "dispatch" ? { ok: true, name: d.next.profile } : { ok: false, error: `no permitted route (${d.next.action}: ${d.reasons.join("; ")})` };
}
