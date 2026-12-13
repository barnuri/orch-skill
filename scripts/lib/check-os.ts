// Which GitHub check runs a host waits for. A check applies to the host OS when its name says that OS (job name or
// workflow matrix label); a name with no OS word, or with several, applies to every host.
export type HostOs = "macos" | "windows" | "linux";
export type CheckOs = HostOs | "any";

export interface CheckRun {
  name: string;
  status: string;
  conclusion: string;
  /** Check-run id, which is the Actions job id (used to read a log and to rerun). */
  id?: string;
}

export interface IgnoredCheck {
  name: string;
  reason: string;
}

export interface CheckPlan {
  host: HostOs;
  /** Checks this host waits for (done or not). */
  waited: string[];
  ignored: IgnoredCheck[];
  pending: string[];
  /** Applicable runs that finished badly, as `name=conclusion`. */
  failed: string[];
  failed_runs: CheckRun[];
}

const WORDS: Record<string, HostOs> = {
  windows: "windows", win: "windows", win32: "windows", win64: "windows",
  macos: "macos", darwin: "macos", osx: "macos", mac: "macos",
  linux: "linux", ubuntu: "linux",
};
const OS_VALUES = new Set<string>(["macos", "windows", "linux", "any"]);
const PASSING = new Set(["success", "skipped", "neutral"]);

export const hostOs = (platform: string = process.platform): HostOs => (platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux");

/** The OS a check name belongs to, or "any". `override` maps exact names (case-insensitive) to an OS and wins over the name words. */
export function checkOs(name: string, override: Record<string, string> = {}): CheckOs {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(override)) if (k.toLowerCase() === lower && OS_VALUES.has(v)) return v as CheckOs;
  const found = new Set<HostOs>();
  for (const tok of lower.split(/[^a-z0-9]+/)) {
    const os = WORDS[tok] ?? (tok.startsWith("windows") ? "windows" : tok.startsWith("macos") ? "macos" : tok.startsWith("ubuntu") ? "linux" : undefined);
    if (os) found.add(os);
  }
  return found.size === 1 ? [...found][0]! : "any";
}

/** Splits the runs of a commit into what this host waits for and what it ignores (with the reason). */
export function planChecks(runs: CheckRun[], host: HostOs, override: Record<string, string> = {}): CheckPlan {
  const plan: CheckPlan = { host, waited: [], ignored: [], pending: [], failed: [], failed_runs: [] };
  for (const r of runs) {
    const os = checkOs(r.name, override);
    if (os !== "any" && os !== host) {
      plan.ignored.push({ name: r.name, reason: `${os} check, this host is ${host}` });
      continue;
    }
    plan.waited.push(r.name);
    if (r.status !== "completed") plan.pending.push(r.name);
    else if (!PASSING.has(r.conclusion)) {
      plan.failed.push(`${r.name}=${r.conclusion}`);
      plan.failed_runs.push(r);
    }
  }
  return plan;
}

/** One-line text of a plan for logs and history. */
export function describePlan(p: CheckPlan): string {
  const parts = [`${p.host}: waited for ${p.waited.join(", ") || "nothing"}`];
  if (p.ignored.length) parts.push(`ignored ${p.ignored.map((i) => `${i.name} (${i.reason})`).join(", ")}`);
  if (p.failed.length) parts.push(`failed ${p.failed.join(", ")}`);
  if (p.pending.length) parts.push(`waiting for ${p.pending.join(", ")}`);
  return parts.join("; ");
}

/** A failed job is a known flake when its log names a flake test and a timeout. */
export function isKnownFlake(log: string, flakes: string[]): boolean {
  return flakes.some((f) => log.includes(f)) && /TIMEOUT|timed out/i.test(log);
}
