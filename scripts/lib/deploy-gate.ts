// The GitHub gate of a deploy for one host: waits only for the checks of this host's OS, retries a known flake once.
import { describePlan, isKnownFlake, planChecks } from "./check-os.ts";
import type { CheckPlan, CheckRun, HostOs } from "./check-os.ts";

export interface GateConfig {
  /** serve.json deploy.check_os_map: check name -> macos|windows|linux|any. */
  check_os_map: Record<string, string>;
  /** Strings a job log must contain (with a timeout) to count as a known flake. */
  flake_names: string[];
  /** Minutes a deploy waits for pending checks before it gives up. */
  pending_timeout_minutes: number;
}

export const DEFAULT_GATE_CONFIG: GateConfig = { check_os_map: {}, flake_names: ["usage-report"], pending_timeout_minutes: 60 };

export interface GateIo {
  /** Log text of a failed job. */
  log(run: CheckRun): string;
  /** Asks GitHub to rerun a failed job; true when it accepted. */
  rerun(run: CheckRun): boolean;
}

export interface GateResult {
  state: "success" | "pending" | "failure";
  detail: string;
  plan: CheckPlan;
  /** Names retried now. */
  retried: string[];
}

/** `already` holds the job names retried earlier for this commit: each job is retried at most once. */
export function evaluateGate(runs: CheckRun[], host: HostOs, cfg: GateConfig, io: GateIo, already: string[] = []): GateResult {
  let plan = planChecks(runs, host, cfg.check_os_map);
  const retried: string[] = [];
  if (plan.pending.length === 0 && plan.failed_runs.length > 0) {
    const flaky = plan.failed_runs.filter((r) => !already.includes(r.name) && isKnownFlake(io.log(r), cfg.flake_names));
    // Every failure must be a retryable flake, otherwise the gate fails now.
    if (flaky.length === plan.failed_runs.length) {
      for (const r of flaky) if (io.rerun(r)) retried.push(r.name);
      if (retried.length) {
        plan = { ...plan, failed: [], failed_runs: [], pending: retried };
        return { state: "pending", detail: `${describePlan(plan)}; retrying known flake ${retried.join(", ")}`, plan, retried };
      }
    }
  }
  const detail = describePlan(plan);
  if (plan.failed.length) return { state: "failure", detail, plan, retried };
  if (plan.pending.length) return { state: "pending", detail, plan, retried };
  return { state: "success", detail, plan, retried };
}
