/** Route sanity: shared types and pure rules (Bun-free). A combo is one host+route+provider+harness+model. */
export interface RouteCombo {
  readonly host: string;
  readonly route: string;
  readonly provider: string;
  readonly harness: string;
  readonly model: string;
}

export interface RouteCandidate extends RouteCombo {
  /** Set when the combo cannot run (not free, not configured, no login). The combo still shows. */
  readonly unavailableReason: string | null;
  readonly free: boolean;
}

export type AttemptResult = "success" | "failed" | "cancelled" | "unproven" | "fallback";

export interface AttemptRecord {
  readonly at: string;
  readonly result: AttemptResult;
  readonly actualModel: string | null;
  readonly reason: string;
}

export interface ComboState {
  readonly id: string;
  /** Persisted. Only a proven success sets it. A later failure or cancellation never clears it. */
  readonly lastVerifiedSuccess: string | null;
  readonly latestAttempt: AttemptRecord | null;
}

export const MAX_SELECTION = 50;

export function comboId(c: RouteCombo): string {
  return [c.host, c.route, c.provider, c.harness, c.model].map((p) => encodeURIComponent(p)).join("|");
}

/** Redacts keys, bearer tokens and URLs with credentials, then caps the length. */
export function sanitizeReason(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\b(sk|gsk|key|ghp|xox[a-z])[-_][A-Za-z0-9_-]{8,}/gi, "[redacted]")
    .replace(/([a-z]+:\/\/)[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/** Fails closed: success needs proof of the requested model and no fallback. */
export function classifyProof(requested: string, proof: { readonly actualModel?: string | null; readonly toolUseOk?: boolean } | null): { result: AttemptResult; reason: string } {
  const actual = proof?.actualModel ?? null;
  if (actual === null || actual === "") return { result: "unproven", reason: "no proof of the actual model" };
  if (actual !== requested) return { result: "fallback", reason: `served by ${sanitizeReason(actual)}, not the requested model` };
  if (proof?.toolUseOk !== true) return { result: "failed", reason: "tool-use task did not pass" };
  return { result: "success", reason: "" };
}

export type SelectionCheck = { ok: true; ids: string[] } | { ok: false; error: string };

/** Server-side selection check: explicit, non-empty, unique, known, available ids only. No implicit all. */
export function validateSelection(ids: unknown, known: ReadonlyMap<string, RouteCandidate>): SelectionCheck {
  if (!Array.isArray(ids) || ids.length === 0) return { ok: false, error: "selection is empty: nothing runs" };
  if (ids.length > MAX_SELECTION) return { ok: false, error: `selection is over ${MAX_SELECTION}` };
  if (!ids.every((i) => typeof i === "string")) return { ok: false, error: "selection must be strings" };
  const unique = [...new Set(ids as string[])];
  for (const id of unique) {
    const c = known.get(id);
    if (c === undefined) return { ok: false, error: `unknown combo ${id}` };
    if (!c.free) return { ok: false, error: `combo ${id} is not free` };
    if (c.unavailableReason !== null) return { ok: false, error: `combo ${id} is unavailable: ${c.unavailableReason}` };
  }
  return { ok: true, ids: unique };
}
