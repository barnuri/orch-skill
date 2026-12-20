import { reconcilerActive, readReconcilerStatus } from "./reconciler-report";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { AutoUpdateSettings, AutoUpdateStatus, StackPlan } from "../../../shared/dto/sandbox-update";
import type { StackUpdateRunner } from "./stack-update-runner";

export const AUTO_DEFAULTS: AutoUpdateSettings = { enabled: false, intervalMinutes: 30 };
const OWNER_APPROVAL = "owner-enabled" as const;
const AUDIT_LIMIT = 10;
/** Nodes that own the PC rollout. While one runs, the auto update waits. */
const ROLLOUT_OWNER = /release-train|rollout/i;
const LIVE = new Set(["running", "waiting", "starting", "pending-start"]);

export interface AutoAudit {
  readonly at: string;
  readonly action: "skipped" | "started" | "done" | "failed";
  readonly reason: string;
  readonly behind: number;
}

/** Commits of master the stack lacks, summed over the images that are behind. */
export function behindCount(plan: StackPlan | null): number {
  return plan === null ? 0 : plan.rows.reduce((sum, row) => sum + (row.state === "current" ? 0 : Math.max(row.missingTotal, row.state === "behind" ? 1 : 0)), 0);
}

/** What an update would act on: each row's running ref and master sha, plus drift. Never the tag alone: the sha of master is part of it. */
const RETRY_BASE_MS = 15 * 60_000;
const RETRY_CAP_MS = 6 * 3_600_000;

export function planSignature(plan: StackPlan): string {
  return JSON.stringify([plan.rows.map((r) => [r.id, r.runningRef, r.masterSha, r.state]), plan.toBuild, (plan.drift ?? []).map((d) => [d.kind, d.actual, d.desired])]);
}

/** Why a rollout owner blocks the update, or null. Reads `rollout.lock` files and the run state of each run under the orch home. */
export function rolloutOwnerBusy(home: string): string | null {
  if (existsSync(join(home, "rollout.lock"))) return "rollout.lock is held";
  const runs = join(home, "runs");
  let names: string[] = [];
  try {
    names = readdirSync(runs);
  } catch {
    return null;
  }
  for (const run of names) {
    if (existsSync(join(runs, run, "rollout.lock"))) return `run ${run} holds rollout.lock`;
    try {
      const state = JSON.parse(readFileSync(join(runs, run, "state.json"), "utf8")) as { nodes?: { id?: string; status?: string }[] | Record<string, { status?: string }> };
      const nodes = Array.isArray(state.nodes) ? state.nodes.map((n) => [n.id ?? "", n] as const) : Object.entries(state.nodes ?? {});
      for (const [id, node] of nodes) if (ROLLOUT_OWNER.test(id) && LIVE.has(node.status ?? "")) return `node ${run}/${id} is ${node.status}`;
    } catch {
      // no readable state
    }
  }
  return null;
}

/**
 * The scheduled sandbox update of this host. Every interval it reads the plan and, when an image is behind origin/master
 * (only reviewed, merged commits reach master), the stack is idle and no rollout owner runs, it starts the same update the
 * Update button starts. That script waits for every Deployment and rolls back with helm on a failure. Each check is audited.
 */
export class AutoUpdater {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextAt: number | null = null;
  private lastAutoAt: string | null = null;
  private watching = false;
  /** Signature of the plan the last automatic update failed on. The same plan is not retried; a changed input is. */
  private failedOn: string | null = null;
  private startedOn: string | null = null;
  private failures = 0;
  private retryAt = 0;
  private readonly dir: string;

  constructor(
    private readonly home: string,
    private readonly runner: StackUpdateRunner,
    private readonly now: () => Date = () => new Date(),
    private readonly ownerBusy: (home: string) => string | null = rolloutOwnerBusy,
  ) {
    this.dir = join(home, "sandbox-update");
    this.lastAutoAt = this.audit().find((item) => item.action === "done")?.at ?? null;
  }

  settings(): AutoUpdateSettings {
    try {
      const s = { ...AUTO_DEFAULTS, ...(JSON.parse(readFileSync(join(this.dir, "auto.json"), "utf8")) as Partial<AutoUpdateSettings>) };
      return s.enabled && s.approval !== OWNER_APPROVAL ? { enabled: false, intervalMinutes: s.intervalMinutes } : s;
    } catch {
      return AUTO_DEFAULTS;
    }
  }

  save(settings: AutoUpdateSettings): AutoUpdateStatus {
    mkdirSync(this.dir, { recursive: true });
    if (settings.enabled && settings.approval !== OWNER_APPROVAL) throw new Error("The owner must explicitly enable automatic updates.");
    writeFileSync(join(this.dir, "auto.json"), JSON.stringify(settings.enabled ? settings : { enabled: false, intervalMinutes: settings.intervalMinutes }));
    if (this.timer !== null) this.schedule();
    return this.status();
  }

  status(): AutoUpdateStatus {
    const s = this.settings();
    return { ...s, behind: behindCount(this.runner.status().plan), lastAutoUpdateAt: this.lastAutoAt, nextCheckAt: s.enabled && this.nextAt !== null ? new Date(this.nextAt).toISOString() : null, audit: this.audit() };
  }

  start(): void {
    this.schedule();
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(): void {
    this.stop();
    if (!this.settings().enabled || this.settings().approval !== OWNER_APPROVAL) { this.nextAt = null; return; }
    const ms = Math.max(1, this.settings().intervalMinutes) * 60_000;
    this.nextAt = this.now().getTime() + ms;
    this.timer = setTimeout(() => void this.tick().finally(() => this.schedule()), ms);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** One check. Public for tests and for the "check now" path. */
  async tick(): Promise<AutoAudit["action"]> {
    const settings = this.settings();
    if (!settings.enabled || settings.approval !== OWNER_APPROVAL) return "skipped";
    if (this.runner.running) return this.log("skipped", "an update is already running", 0);
    await this.runner.refreshPlan(true);
    const status = this.runner.status();
    const behind = behindCount(status.plan);
    if (status.plan === null) return this.log("skipped", `no plan: ${status.planError ?? "unknown"}`, 0);
    if (status.plan.imagesVerified === false) return this.log("skipped", "immutable images are not verified; check registry availability and image digests", behind);
    if (status.plan.healthy === false) return this.log("skipped", "the current stack is unhealthy; repair health before updating", behind);
    if (status.plan.toBuild.length === 0 && (status.plan.drift?.length ?? 0) === 0) return "skipped";
    if (status.plan.runningTasks.length > 0) return this.log("skipped", `${status.plan.runningTasks.length} task(s) running`, behind);
    const lock = this.runner.ownerState();
    if (lock.state !== "free") return this.log("skipped", `external update owner: ${lock.state === "ambiguous" ? lock.reason : lock.state}`, behind);
    if (reconcilerActive(readReconcilerStatus(this.home, new Date()))) return this.log("skipped", "the sandbox reconciler is active on this home", behind);
    const owner = this.ownerBusy(this.home);
    if (owner !== null) return this.log("skipped", `rollout owner busy: ${owner}`, behind);
    const signature = planSignature(status.plan);
    if (this.failedOn !== signature) this.failures = 0; // a fresh plan is tried at once
    else if (this.now().getTime() < this.retryAt) return this.log("skipped", `the last automatic update failed on this same plan; next probe at ${new Date(this.retryAt).toISOString()}`, behind);
    this.startedOn = signature;
    this.runner.start({ confirmRunningTasks: false });
    this.log("started", `applying ${status.plan.toBuild.length > 0 ? status.plan.toBuild.join(", ") : status.plan.drift?.map((item) => item.kind).join(", ") ?? "merged state"}`, behind);
    this.watch(behind);
    return "started";
  }

  private watch(behind: number): void {
    if (this.watching) return;
    this.watching = true;
    const poll = (): void => {
      if (this.runner.running) {
        setTimeout(poll, 2000);
        return;
      }
      this.watching = false;
      const s = this.runner.status();
      if (s.state === "done") this.lastAutoAt = s.finishedAt;
      this.failedOn = s.state === "done" ? null : this.startedOn;
      if (s.state === "done") this.failures = 0;
      else {
        this.failures += 1;
        this.retryAt = this.now().getTime() + Math.min(RETRY_CAP_MS, RETRY_BASE_MS * 2 ** (this.failures - 1));
      }
      this.log(s.state === "done" ? "done" : "failed", `${s.message}${s.rolledBack ? " (rolled back)" : ""}`, behind);
    };
    setTimeout(poll, 2000);
  }

  private log(action: AutoAudit["action"], reason: string, behind: number): AutoAudit["action"] {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(join(this.dir, "auto-audit.jsonl"), `${JSON.stringify({ at: this.now().toISOString(), action, reason, behind } satisfies AutoAudit)}\n`);
    return action;
  }

  private audit(): AutoAudit[] {
    try {
      return readFileSync(join(this.dir, "auto-audit.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as AutoAudit).slice(-AUDIT_LIMIT).reverse();
    } catch {
      return [];
    }
  }
}
