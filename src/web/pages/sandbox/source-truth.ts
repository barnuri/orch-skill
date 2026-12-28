import type { FreeKeyRow } from "../../../shared/dto/sandbox-free-keys";
import { resetsIn, type BudgetSource } from "./budget-view";

/** One state vocabulary for the Free model keys card and the Budget board. */
export type TruthWord = "ready" | "cooling" | "quarantined" | "no key" | "inactive" | "needs login" | "not certified free" | "no working model" | "unverified";

export interface SourceTruth {
  readonly word: TruthWord;
  /** Why, in one sentence. Empty when the state needs no explanation. */
  readonly reason: string;
  /** Epoch ms of the next try, or null. */
  readonly until: number | null;
}

const WORD_HELP: Readonly<Partial<Record<TruthWord, string>>> = {
  cooling: "Cooling: the provider answered with a quota or rate limit. The dispatcher skips it until the time shown, then tries it again.",
  "no working model": "Key saved, no working model: llm-hub probed every candidate model and none answered. The reason is shown under the provider.",
  unverified: "Unverified: llm-hub has not probed this provider's models yet.",
  quarantined: "Quarantined: the dispatcher stopped using it after repeated failures. It tries it again at the time shown.",
};

export function wordHelp(word: TruthWord): string {
  return WORD_HELP[word] ?? "";
}

/** The budget sources of one provider key row: `key:<provider>:N`. */
export function budgetSourcesOf(provider: string, sources: readonly BudgetSource[]): readonly BudgetSource[] {
  return sources.filter((source) => source.id.startsWith(`key:${provider}:`));
}

function hasActiveKey(row: FreeKeyRow): boolean {
  return !row.needsKey || row.keys.some((key) => key.enabled);
}

/**
 * The one answer for a provider. Key presence comes from the keys card (the llm-hub reads the key files).
 * Cooling and quarantine come from the dispatcher budget, because it decides who serves, and fall back to the llm-hub cooling.
 */
export function providerTruth(row: FreeKeyRow, sources: readonly BudgetSource[]): SourceTruth {
  if (!hasActiveKey(row)) return { word: "no key", reason: "No enabled key saved for this provider.", until: null };
  if (row.needsKey && row.state === "no_key") {
    const extra = row.needsAccountId ? " This provider also needs the account ID." : "";
    return { word: "inactive", reason: `A key is saved, but the llm-hub reports no active key.${extra}`, until: null };
  }
  const held = budgetSourcesOf(row.provider, sources).find((source) => source.state === "quarantined" || source.state === "cooling");
  if (held !== undefined) return { word: held.state as "cooling" | "quarantined", reason: held.reason ?? "", until: held.until };
  if (row.state === "cooling") return { word: "cooling", reason: row.cooldownReason, until: row.cooledUntilMs };
  if (row.verification === "no_working_model") return { word: "no working model", reason: row.verificationReason === "" ? "No model passed its probe." : row.verificationReason, until: null };
  if (row.verification === "unprobed") return { word: "unverified", reason: "No model was probed yet.", until: null };
  return { word: "ready", reason: "", until: null };
}

/** The same answer for one budget source row. A budget source that is not a key row keeps its own state. */
export function sourceTruth(source: BudgetSource, rows: readonly FreeKeyRow[]): SourceTruth {
  const own: SourceTruth = source.state === "needs-key" ? { word: "no key", reason: "", until: null }
    : source.state === "needs-login" ? { word: "needs login", reason: "", until: null }
    : source.state === "uncertified" ? { word: "not certified free", reason: source.reason ?? "", until: null }
    : { word: source.state, reason: source.reason ?? "", until: source.until };
  const match = /^key:([^:]+):\d+$/.exec(source.id);
  if (match === null) return own;
  const row = rows.find((candidate) => candidate.provider === match[1]);
  if (row === undefined) return own;
  const truth = providerTruth(row, [source]);
  return truth;
}

/** "cooling in 5m" style label with the same words everywhere. */
export function truthLabel(truth: SourceTruth, now: number): string {
  if ((truth.word === "cooling" || truth.word === "quarantined") && truth.until !== null) return `${truth.word}, retry ${resetsIn(truth.until, now)}`;
  if (truth.word === "no working model") return "Key saved, no working model";
  return truth.word;
}

export function truthStatus(word: TruthWord): string {
  switch (word) {
    case "ready": return "done";
    case "cooling": return "waiting";
    case "quarantined": return "error";
    case "no working model": return "waiting";
    default: return "skipped";
  }
}
