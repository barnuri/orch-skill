/**
 * Owner-only setup items: a key, a login or a host prerequisite that only the owner can supply.
 * A missing item is never "needs you": it is a card on the Setup page (#/sandbox/setup/items) and the
 * idle autopilot parks the requirement as `waiting-setup` until the card turns ok.
 */
export type SetupItemKind = "key" | "login" | "prereq";

export interface SetupItem {
  readonly id: string;
  readonly name: string;
  readonly kind: SetupItemKind;
  /** What works once the item is ok. */
  readonly unlocks: string;
  /** Text patterns (case-insensitive) that name this item in a gap, a follow-up or a needs-user reason. */
  readonly match: readonly string[];
  /** key: the secrets file name on this host. */
  readonly secretFile?: string;
  /** key: where the save goes. */
  readonly save?: "free-key" | "ranking-key" | "jules-key";
  /** login: harness id of the login Job. */
  readonly harness?: string;
  /** prereq: the command the owner runs. */
  readonly command?: string;
}

export const SETUP_ITEMS: readonly SetupItem[] = [
  { id: "zai", name: "Z.ai API key", kind: "key", unlocks: "The free GLM Flash models in llm-hub.", match: ["\\bz\\.?ai\\b", "zai[- ]api[- ]key", "\\bglm\\b"], secretFile: "zai-api-key", save: "free-key" },
  { id: "nvidia", name: "NVIDIA NIM API key", kind: "key", unlocks: "Hosted open models from build.nvidia.com in llm-hub.", match: ["\\bnvidia\\b", "\\bnvapi\\b", "\\bnim\\b"], secretFile: "nvidia-api-key", save: "free-key" },
  { id: "openrouter", name: "OpenRouter API key", kind: "key", unlocks: "OpenRouter :free models in llm-hub.", match: ["\\bopen ?router\\b"], secretFile: "openrouter-api-key", save: "free-key" },
  { id: "artificial-analysis", name: "Artificial Analysis API key", kind: "key", unlocks: "The Intelligence Index ranking input for Smart Auto.", match: ["artificial[- ]?analysis"], secretFile: "artificial-analysis-api-key", save: "ranking-key" },
  { id: "jules", name: "Google Jules API key", kind: "key", unlocks: "Jules as an opt-in source for public repositories.", match: ["\\bjules\\b"], save: "jules-key" },
  { id: "kiro", name: "Amazon Kiro login", kind: "login", unlocks: "Kiro as an opt-in may-train source.", match: ["\\bkiro\\b"], harness: "kiro" },
  { id: "devin", name: "Devin login", kind: "login", unlocks: "Devin as an opt-in may-train source.", match: ["\\bdevin\\b"], harness: "devin" },
  { id: "cursor", name: "Cursor login", kind: "login", unlocks: "Cursor agent as an opt-in may-train source.", match: ["\\bcursor[- ]?(agent )?login\\b", "\\bcursor\\b.*\\b(login|sign[- ]?in|signed)\\b"], harness: "cursor" },
  { id: "copilot", name: "GitHub Copilot Free login", kind: "login", unlocks: "Copilot CLI on public repositories and may-train tasks.", match: ["\\bcopilot\\b"], harness: "copilot" },
  { id: "cline", name: "Cline login", kind: "login", unlocks: "Cline's free cloud models.", match: ["\\bcline\\b"], harness: "cline" },
  { id: "minikube", name: "Sandbox cluster (minikube) running", kind: "prereq", unlocks: "The dispatcher, live sandbox proofs, login Jobs and scheduled jobs.", match: ["\\bminikube\\b", "cluster (is )?(stopped|down|not running)", "dispatcher (is )?(stopped|down|not running)"], command: "minikube start" },
  { id: "pc-sandbox", name: "PC sandbox host reachable", kind: "prereq", unlocks: "Rollouts and live checks on the PC sandbox.", match: ["\\bpc\\b.*\\b(offline|unreachable|not reachable|down|asleep)\\b", "(offline|unreachable) pc\\b"], command: "Wake the PC and start the orch service (orch serve)." },
];

/** Words that make a match an owner-only need rather than a mere mention (a passing test that names Jules is not a need). */
const NEED = /\b(missing|no |not (set|configured|signed|logged|running|reachable)|needs?|requires?|without|stopped|down|blocked|unset|absent|offline|unreachable|sign[- ]?in|log[- ]?in|login|api key|key)\b/i;

export function setupItemById(id: string): SetupItem | undefined {
  return SETUP_ITEMS.find((item) => item.id === id);
}

/** The first setup item a sentence of `text` names together with a need word, else null. */
export function matchSetupItem(text: string | null | undefined): SetupItem | null {
  if (!text) return null;
  const parts = text.split(/\n+|(?<=[.;])\s+/);
  for (const part of parts) {
    if (!NEED.test(part)) continue;
    const item = SETUP_ITEMS.find((it) => it.match.some((p) => new RegExp(p, "i").test(part)));
    if (item) return item;
  }
  return null;
}

export type SetupItemStatus = "ok" | "missing" | "unknown";

export interface SetupItemState {
  readonly id: string;
  readonly status: SetupItemStatus;
  /** Why, in words. Never a value. */
  readonly detail: string;
  readonly checked_at: string;
}

/** The dashboard link of an item's card. */
export const setupItemHash = (id: string): string => `#/sandbox/setup/items?item=${encodeURIComponent(id)}`;
