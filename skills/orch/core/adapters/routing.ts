// Profile and model routing. Ported from lib/adapters/routing.sh and budget_check (scripts/dispatch.ts).
// Bun built-ins only. Pure over the parsed profiles.json, plus the budget snapshot read.
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { profileAllowedFor } from "../../../../src/shared/profile-usage.ts";
import { isSmartAutoModel, validateSmartAutoProfiles } from "./smart-auto.ts";

export const PROFILE_PICK_USAGE =
  'dispatch.ts profile pick "<task>" [--complexity trivial|small|medium|large] [--kind K] [--learn] [--policy free-only] [--data-policy no-train|may-train] [--role any-profile|any-profile-cheapest|any-profile-efficient] [--exclude a,b] [--profile NAME] [--sandbox]\n  dispatch.ts profile route   (pure: AnyProfileRequest JSON on stdin, AnyProfileDecision JSON on stdout)';
export const MODEL_LIST_USAGE = "dispatch.ts model list [--profile P] [--harness H]";
export const DEFAULT_BUDGET_THRESHOLD = 85;
export const snapshotMaxAgeSecs = (): number => Number(process.env.HARNESS_ORCH_SNAPSHOT_MAX_AGE ?? 900);

export type Catalog = { profiles?: Record<string, any>; models?: Record<string, any>; settings?: Record<string, any> };

const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const hasHarness = (m: any, h: string) => Array.isArray(m?.harnesses) && m.harnesses.includes(h);
// A model serves a profile on its own harness, on the active harness, or (hub models) on any harness once swapped.
/** Harnesses that reach the hub natively: every model tagged "hub" is served by them, whatever its `harnesses` list says. */
const HUB_NATIVE_HARNESSES = ["freehand"];

function serves(cat: Catalog, m: any, prof: any): boolean {
  if (hasHarness(m, prof?.harness)) return true;
  if (HUB_NATIVE_HARNESSES.includes(prof?.harness) && Array.isArray(m?.tags) && m.tags.includes("hub")) return true;
  const eff = effectiveHarness(cat, prof);
  if (eff === prof?.harness) return false;
  return hasHarness(m, eff) || (Array.isArray(m?.tags) && m.tags.includes("hub"));
}

export async function readCatalog(file: string): Promise<Catalog> {
  const cat: Catalog = JSON.parse(await readFile(file, "utf8"));
  validateSmartAutoProfiles(cat?.profiles);
  return cat;
}

// active_harness: settings.active_harness, when set, replaces the harness of every profile
// (except profiles with harness_pin: true). Profiles stay harness-free; only the harness swaps.
export function activeHarness(cat: Catalog): string {
  const v = cat.settings?.active_harness;
  return typeof v === "string" ? v.trim() : "";
}

// The harness a profile runs on now: settings.active_harness unless the profile pins its own.
export function effectiveHarness(cat: Catalog, prof: any): string {
  const own = String(prof?.harness ?? "");
  const active = activeHarness(cat);
  return active !== "" && prof?.harness_pin !== true ? active : own;
}

// A profile orch can start now: enabled and its effective harness is not disabled.
export function profileRunnable(cat: Catalog, name: string): boolean {
  const p = cat.profiles?.[name];
  return !!p && p.enabled !== false && !list(cat.settings?.disabled_harnesses).includes(effectiveHarness(cat, p));
}

// harness_disabled: settings.disabled_harnesses lists the harness.
export function hasHarnessDisabled(cat: Catalog, harness: string): boolean {
  return list(cat.settings?.disabled_harnesses).includes(harness);
}

// settings.<key>, or the default when the key is null or missing (setting_get).
export function setting(cat: Catalog, key: string, dflt: string): string {
  const v = cat.settings?.[key];
  return v === undefined || v === null || v === false ? dflt : String(v);
}

// An allowed_models entry: exact id or slug, or a prefix ending in "*".
export function entryMatches(id: string, slug: string, entry: string): boolean {
  if (entry.endsWith("*")) {
    const pre = entry.slice(0, -1);
    return pre === "" || id.startsWith(pre) || slug.startsWith(pre);
  }
  return entry === id || entry === slug;
}

function modelAllowed(id: string, slug: string, allowed: string[]): boolean {
  return allowed.some((e) => entryMatches(id, slug ?? "", e));
}

// The catalog model for a profile's model field: by id first, then by slug on the profile's harness.
export function modelIdResolve(cat: Catalog, profile: string): string | null {
  const prof = cat.profiles?.[profile];
  if (!prof || !prof.model) return null;
  if (cat.models?.[prof.model]) return prof.model;
  const hit = Object.entries(cat.models ?? {}).find(([, m]) => m.slug === prof.model && serves(cat, m, prof));
  return hit ? hit[0] : null;
}

export function modelSlugResolve(cat: Catalog, profile: string, ref: string): string | null {
  const prof = cat.profiles?.[profile];
  if (!prof) return null;
  if (cat.models?.[ref]) return cat.models[ref].slug;
  const hit = Object.values(cat.models ?? {}).find((m: any) => m.slug === ref && serves(cat, m, prof));
  return hit ? (hit as any).slug : ref;
}

export function canonicalModelRef(cat: Catalog, ref: string): { model: string; modelId: string | null } {
  const spec = cat.models?.[ref];
  if (!spec) return { model: ref, modelId: null };
  return { model: spec.slug || ref, modelId: ref };
}

export function modelIdAllowed(cat: Catalog, profile: string, modelId: string): boolean {
  const prof = cat.profiles?.[profile];
  if (!prof) return false;
  const allowed = list(prof.allowed_models);
  if (allowed.length === 0) return true;
  const spec = cat.models?.[modelId];
  return !!spec && modelAllowed(modelId, spec.slug, allowed);
}

// node_model_override: the model id a node's explicit --model forces on its profile, or "" when the
// profile model applies. A Smart Auto selector stays with the hub (""). A concrete model must be on the
// profile's harness and in allowed_models; otherwise the error text says why.
export function nodeModelOverride(cat: Catalog, profile: string, ref: string): { modelId: string; error: string } {
  if (ref === "" || isSmartAutoModel(ref)) return { modelId: "", error: "" };
  const prof = cat.profiles?.[profile];
  if (!prof) return { modelId: "", error: "" };
  const byId = cat.models?.[ref];
  const hit =
    byId && serves(cat, byId, prof)
      ? ref
      : Object.entries(cat.models ?? {}).find(([, m]) => m.slug === ref && serves(cat, m, prof))?.[0];
  if (!hit)
    return {
      modelId: "",
      error: `model ${ref} is not served by profile ${profile} (harness ${effectiveHarness(cat, prof)}); use a profile on a harness that serves it, or change --model`,
    };
  if (!modelIdAllowed(cat, profile, hit))
    return { modelId: "", error: `model ${hit} is not in allowed_models of profile ${profile}` };
  return { modelId: hit, error: "" };
}

// @tsv escaping: backslash, tab, newline and carriage return.
const tsv = (v: unknown) =>
  String(v ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\t/g, "\\t")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");

// model list rows: [id, slug, description, cost, quality] for a profile, a harness, or all models.
export function modelListText(cat: Catalog, profile: string, harness: string): string {
  const models = Object.entries(cat.models ?? {});
  let rows: [string, any][];
  if (profile !== "") {
    const prof = cat.profiles?.[profile];
    if (!prof) return "";
    const allowed = list(prof.allowed_models);
    rows = models.filter(
      ([id, m]) => hasHarness(m, prof.harness) && (allowed.length === 0 || modelAllowed(id, m.slug, allowed)),
    );
  } else {
    rows = models.filter(([, m]) => harness === "" || hasHarness(m, harness));
  }
  return rows.map(([id, m]) => [id, m.slug, m.description, m.cost, m.quality].map(tsv).join("\t") + "\n").join("");
}

const RANK: Record<string, number> = { trivial: 1, small: 2, medium: 3, large: 4 };
const rank = (x: string) => RANK[x] ?? 3;

function inBand(p: any, c: string): boolean {
  return (
    (p.min_complexity ? rank(c) >= rank(p.min_complexity) : true) &&
    (p.max_complexity ? rank(c) <= rank(p.max_complexity) : true)
  );
}

function costScore(p: any, budgetOk: boolean): number {
  const cost = p.cost ?? "subscription";
  if (!budgetOk)
    return ({ free: 0, low: 1, subscription: 4, metered: 3, high: 5 } as Record<string, number>)[cost] ?? 3;
  return ({ free: 2, low: 1, subscription: 0, metered: 1, high: 3 } as Record<string, number>)[cost] ?? 0;
}

function activeMemory(mem: any[], name: string, kind: string): any[] {
  return mem.filter(
    (entry) =>
      entry.profile === name && entry.reverted_at === undefined && (kind === "" || (entry.task_kind ?? "") === kind),
  );
}

function memoryBoost(mem: any[], name: string, kind: string): number {
  return activeMemory(mem, name, kind).filter((entry) => entry.outcome === "success").length;
}

export interface ProfilePickOptions {
  policy?: string;
  dataPolicy?: string;
}

// settings.free_only: routing never picks a profile that is not free, whatever --policy says.
export function freeOnly(cat: Catalog): boolean {
  return cat.settings?.free_only === true;
}

export function profileIsFree(p: any): boolean {
  return p?.free === true || p?.cost === "free";
}

export function profileEligible(p: any, options: ProfilePickOptions = {}): boolean {
  if (p.harness === "freebuff") return false;
  if (["antigravity", "gemini", "amp"].includes(p.harness) && p.route === "hub") return false;
  if (options.policy === "free-only" && !profileIsFree(p)) return false;
  if (options.dataPolicy !== "no-train") return true;
  return p.route === "hub" || p.source !== "native" || p.data_policy === "no-train";
}

function betaSample(alpha: number, beta: number, random: () => number): number {
  const x = gammaSample(alpha, random);
  const y = gammaSample(beta, random);
  return x / (x + y);
}

function gammaSample(shape: number, random: () => number): number {
  if (shape < 1) {
    return gammaSample(shape + 1, random) * Math.pow(Math.max(random(), Number.EPSILON), 1 / shape);
  }
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  while (true) {
    const normal = normalSample(random);
    const v = Math.pow(1 + c * normal, 3);
    if (v <= 0) continue;
    const uniform = Math.max(random(), Number.EPSILON);
    if (Math.log(uniform) < (normal * normal) / 2 + d - d * v + d * Math.log(v)) return d * v;
  }
}

function normalSample(random: () => number): number {
  const first = Math.max(random(), Number.EPSILON);
  return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * random());
}

function learnedScore(mem: any[], name: string, kind: string, random: () => number): number {
  const rows = activeMemory(mem, name, kind);
  const success = rows.filter((entry) => entry.outcome === "success").length;
  const failure = rows.filter((entry) => entry.outcome === "failure" || entry.outcome === "partial").length;
  return betaSample(success + 1, failure + 1, random);
}

// profile pick: the lowest score wins.
export function profilePick(
  cat: Catalog,
  mem: any[],
  complexity: string,
  kind: string,
  budgetOk: boolean,
  learn = false,
  random: () => number = Math.random,
  options: ProfilePickOptions = {},
): { name: string; modelId: string | null; reason: string } | null {
  const disabled = list(cat.settings?.disabled_harnesses);
  options = freeOnly(cat) ? { ...options, policy: "free-only" } : options;
  const scored = Object.entries(cat.profiles ?? {})
    .filter(
      ([name, p]) =>
        p.enabled !== false &&
        !disabled.includes(effectiveHarness(cat, p)) &&
        profileAllowedFor(cat, name, "runs") &&
        inBand(p, complexity) &&
        (!learn || p.cost === "free") &&
        profileEligible(p, options),
    )
    .map(([name, p]) => ({
      name,
      score: learn
        ? learnedScore(mem, name, kind, random)
        : memoryBoost(mem, name, kind) * -10 + costScore(p, budgetOk) + (10 - (p.priority ?? 5)),
    }))
    .sort((a, b) =>
      learn
        ? b.score - a.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
        : a.score - b.score || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    );
  const pick =
    scored[0]?.name ?? (learn || options.policy || options.dataPolicy ? "" : setting(cat, "default_profile", ""));
  if (!pick) return null;
  const modelId = modelIdResolve(cat, pick);
  let reason = `complexity=${complexity}`;
  if (kind) reason += ` kind=${kind}`;
  if (options.policy) reason += ` policy=${options.policy}`;
  if (options.dataPolicy) reason += ` data_policy=${options.dataPolicy}`;
  if (!budgetOk) reason += " budget_tight";
  if (learn) reason += " learned=thompson free_only";
  return { name: pick, modelId, reason };
}

// budget_check (dispatch.ts): true when every rate-limit window is below the threshold, or when
// no gating applies (no snapshot, stale snapshot, not a subscription account). False = avoid Claude.
export async function budgetCheck(cat: Catalog): Promise<boolean> {
  return (await budgetVerdict(cat)).ok;
}

export async function budgetVerdict(cat: Catalog): Promise<{ ok: boolean; reason: string }> {
  const threshold = Number(
    process.env.HARNESS_ORCH_BUDGET_THRESHOLD ?? setting(cat, "budget_threshold", String(DEFAULT_BUDGET_THRESHOLD)),
  );
  const snapFile =
    process.env.CLAUDE_USAGE_SNAPSHOT ?? join(process.env.HOME || homedir(), ".claude", "usage-snapshot.json");
  let snap: any;
  try {
    snap = JSON.parse(await readFile(snapFile, "utf8"));
  } catch {
    return { ok: true, reason: `no snapshot at ${snapFile}, assuming safe` };
  }
  if (snap?.api?.type !== "subscription")
    return { ok: true, reason: "account is not subscription, no rate-limit gating" };
  let snapMs = Date.parse(snap.captured_at ?? "");
  if (Number.isNaN(snapMs)) snapMs = (await stat(snapFile)).mtimeMs;
  const age = Math.round((Date.now() - snapMs) / 1000);
  if (age > snapshotMaxAgeSecs()) return { ok: true, reason: `snapshot is old (${age}s), assuming safe` };
  for (const w of ["five_hour", "day", "week", "seven_day"]) {
    const pct = snap.rate_limits?.[w]?.used_percentage;
    if (pct === undefined || pct === null || pct === "") continue;
    if (Number(pct) >= threshold)
      return { ok: false, reason: `${w.replace("_", "-")} window at ${pct}% (threshold ${threshold}%)` };
  }
  return { ok: true, reason: `all windows below ${threshold}%` };
}

// swappedModel: the model a swapped harness gets for a profile. A swapped harness talks only to the hub,
// so it gets the hub slug of a served hub model, else (llm_hub.mode smart-auto) hub/smart-auto-<tier>.
// It never gets the profile's own model when the hub does not serve it. `served` (hub model ids) narrows the check.
export function swappedModel(cat: Catalog, prof: any, modelId: string, tier: string, served?: Set<string>): { model: string; error: string } {
  const harness = effectiveHarness(cat, prof);
  const m: any = cat.models?.[modelId];
  const tags: string[] = Array.isArray(m?.tags) ? m.tags : [];
  const slug = String(m?.slug ?? "");
  const hubSlug = tags.includes("hub") && !tags.includes("hub-unserved") && slug.includes("/");
  if (hubSlug && (!served || served.has(slug))) return { model: slug, error: "" };
  if (slug === "free/auto" && tags.includes("hub")) {
    return { model: "", error: "The hub does not serve free/auto. Check free provider availability." };
  }
  if ((cat.settings?.llm_hub?.mode ?? "") === "smart-auto") {
    const t = ["efficiency", "balance", "intelligence", "fast"].includes(tier) ? tier : String(prof?.smart_auto?.tier ?? "") || "balance";
    const model = `hub/smart-auto-${t}`;
    if (!served || served.has(model)) return { model, error: "" };
  }
  return { model: "", error: `model ${modelId || String(prof?.model ?? "") || "(none)"} has no hub mapping for swapped harness ${harness} (profile harness ${prof?.harness}); pin the profile (harness_pin: true), give it a hub model, or set settings.llm_hub.mode smart-auto` };
}
