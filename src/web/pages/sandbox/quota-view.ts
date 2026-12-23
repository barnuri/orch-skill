import type { BudgetView } from "../../../shared/dto/sandbox";
type BudgetSource = BudgetView["sources"][number];
import type { FreeKeyRow } from "../../../shared/dto/sandbox-free-keys";

export type QuotaKind = "provider" | "native" | "harness";
export type QuotaLevel = "none" | "unknown" | "ok" | "warn" | "high" | "crit" | "out";
export type Availability = "available" | "no key" | "no login" | "not installed" | "unavailable";
export type HarnessAvail = Readonly<Record<string, { readonly available: boolean; readonly reason?: string | undefined }>>;

export interface QuotaCardData {
  readonly id: string;
  readonly kind: QuotaKind;
  readonly name: string;
  readonly logo: string;
  readonly availability: Availability;
  readonly level: QuotaLevel;
  /** Percent used, or null when unknown. */
  readonly pct: number | null;
  readonly used: number | null;
  readonly limit: number | null;
  readonly unit: string;
  readonly resetsAt: number | null;
  readonly coolingUntil: number | null;
  readonly note: string;
}

export const LEVEL_LABEL: Readonly<Record<QuotaLevel, string>> = { none: "no quota", unknown: "quota unknown", ok: "has quota", warn: "50% used or more", high: "75% used or more", crit: "90% used or more", out: "out of quota" };

/** 5 levels from percent used. Unknown percent is never green: it is "unknown" (or out). */
export function levelOf(pct: number | null, out: boolean): QuotaLevel {
  if (out) return "out";
  if (pct === null) return "unknown";
  if (pct >= 90) return "crit";
  if (pct >= 75) return "high";
  if (pct >= 50) return "warn";
  return "ok";
}

interface Usage { readonly pct: number | null; readonly used: number | null; readonly limit: number | null; readonly unit: string; readonly resetsAt: number | null }

/** The most used window with a known limit across the given sources. */
export function usageOf(sources: readonly BudgetSource[]): Usage {
  let best: Usage = { pct: null, used: null, limit: null, unit: "", resetsAt: null };
  for (const source of sources) {
    for (const w of source.windows) {
      if (w.limit === null || w.limit <= 0) continue;
      const pct = Math.min(100, (w.used / w.limit) * 100);
      if (best.pct === null || pct > best.pct) best = { pct, used: w.used, limit: w.limit, unit: `${w.metric}/${w.window}`, resetsAt: w.resets_at };
    }
  }
  return best;
}

function held(sources: readonly BudgetSource[]): BudgetSource | undefined {
  return sources.find((s) => s.state === "cooling" || s.state === "quarantined");
}

function harnessAvailability(entry: HarnessAvail[string] | undefined): Availability {
  if (entry === undefined) return "unavailable";
  if (entry.available) return "available";
  const reason = (entry.reason ?? "").toLowerCase();
  if (/login|sign.?in|auth/.test(reason)) return "no login";
  if (/key|token|secret/.test(reason)) return "no key";
  return "not installed";
}

export function buildQuotaCards(budget: BudgetView | null, rows: readonly FreeKeyRow[], harnesses: HarnessAvail | null): QuotaCardData[] {
  const sources = budget?.sources ?? [];
  const cards: QuotaCardData[] = [];
  for (const row of rows) {
    const own = sources.filter((s) => s.id.startsWith(`key:${row.provider}:`));
    const keyed = row.keys.some((k) => k.enabled);
    const hold = held(own);
    const cooling = hold !== undefined || row.state === "cooling" || row.state === "exhausted";
    const usage = usageOf(own);
    const availability: Availability = !keyed ? "no key" : "available";
    cards.push({
      id: `provider:${row.provider}`, kind: "provider", name: row.name, logo: row.provider, availability,
      level: availability === "available" ? levelOf(usage.pct, cooling) : "none", ...usage,
      coolingUntil: cooling ? (hold?.until ?? row.cooledUntilMs) : null,
      note: cooling ? (hold?.reason ?? row.cooldownReason) : "",
    });
  }
  for (const n of budget?.natives?.rows ?? []) {
    const limit = n.learned_limit !== null && n.learned_limit > 0 ? n.learned_limit : null;
    const pct = limit === null ? null : Math.min(100, (n.used_today / limit) * 100);
    const cooling = n.state === "cooling";
    const usable = n.state === "ready" || cooling;
    cards.push({
      id: `native:${n.key}`, kind: "native", name: n.label, logo: n.source === "kilo" ? "kilo" : "zen",
      availability: usable ? "available" : "unavailable", level: usable ? levelOf(pct, cooling) : "none", pct,
      used: n.used_today, limit, unit: "requests/day", resetsAt: n.resets_at, coolingUntil: cooling ? n.resets_at : null, note: n.reason ?? "",
    });
  }
  const logins = sources.filter((s) => s.kind === "harness-login");
  const names = new Set<string>([...Object.keys(harnesses ?? {}), ...logins.map((s) => s.id.replace(/^login:/, ""))]);
  for (const name of [...names].sort()) {
    const own = logins.filter((s) => s.id === `login:${name}`);
    const availability = harnessAvailability(harnesses?.[name] ?? (own.length > 0 ? { available: !own.some((s) => s.state === "needs-login") } : undefined));
    const hold = held(own);
    const usage = usageOf(own);
    cards.push({
      id: `harness:${name}`, kind: "harness", name, logo: name, availability,
      level: availability === "available" ? levelOf(usage.pct, hold !== undefined) : "none", ...usage,
      coolingUntil: hold?.until ?? null, note: hold?.reason ?? harnesses?.[name]?.reason ?? "",
    });
  }
  return cards;
}

export interface QuotaFilter { readonly onlyQuota: boolean; readonly onlyAvailable: boolean; readonly kind: "all" | QuotaKind; readonly text: string }

export function filterCards(cards: readonly QuotaCardData[], f: QuotaFilter): QuotaCardData[] {
  const q = f.text.trim().toLowerCase();
  return cards.filter((c) =>
    (!f.onlyQuota || (c.availability === "available" && c.level !== "out" && c.level !== "unknown" && c.level !== "none")) &&
    (!f.onlyAvailable || c.availability === "available") &&
    (f.kind === "all" || c.kind === f.kind) &&
    (q === "" || `${c.name} ${c.id} ${c.availability}`.toLowerCase().includes(q)));
}
