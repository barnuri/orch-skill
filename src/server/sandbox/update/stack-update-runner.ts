import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { StackPlan, UpdateHistoryItem, UpdateInput, UpdateState, UpdateStatus } from "../../../shared/dto/sandbox-update";
import { UPDATE_STAGES } from "../../../shared/dto/sandbox-update";
import type { ScriptEvent, ScriptResult, StackScript } from "./stack-script";
import { UpdateOwnerLock } from "./update-owner-lock";
import { ownerPaths } from "./owner-paths";
import { readReconcilerStatus } from "./reconciler-report";

const MAX_LINES = 1000;
const TAIL_LINES = 200;
const PLAN_MAX_AGE_MS = 30_000;
const HISTORY_LIMIT = 10;

export class UpdateBusyError extends Error {}

type UpdateOutcome = Pick<UpdateStatus, "state" | "finishedAt" | "message" | "rolledBack">;

interface Saved {
  state: UpdateState;
  message: string;
  stage: UpdateStatus["stage"];
  fix: string | null;
  rolledBack: boolean;
  plan: StackPlan | null;
  planError: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lines: string[];
}

const EMPTY: Saved = { state: "idle", message: "", stage: null, fix: null, rolledBack: false, plan: null, planError: null, startedAt: null, finishedAt: null, lines: [] };

function stageOf(value: string | null): UpdateStatus["stage"] {
  return (UPDATE_STAGES as readonly string[]).includes(value ?? "") ? (value as UpdateStatus["stage"]) : null;
}

/**
 * Runs the sandbox stack update for the owner. `status()` reads the plan (kept for 30 s, refreshed in the
 * background), `start()` runs the update once at a time, and every finished update is appended to the
 * history that the Updates page shows next to the deploys. All the heavy work is in the agent-sandbox
 * script. State survives a restart: an update that died with the server shows as failed.
 */
export class StackUpdateRunner {
  private saved: Saved;
  private offset = 0;
  private refreshing: Promise<void> | null = null;
  private inflight: Promise<void> | null = null;
  private planAt = 0;
  private readonly dir: string;
  private readonly owner: UpdateOwnerLock;

  constructor(
    private readonly home: string,
    private readonly script: StackScript,
    private readonly now: () => Date = () => new Date(),
    paths = ownerPaths(home),
  ) {
    this.dir = join(home, "sandbox-update");
    this.owner = new UpdateOwnerLock(paths);
    this.saved = this.load();
  }

  /** Who holds owner.lock, read-only (fail closed: ambiguous is not free). */
  ownerState() {
    return this.owner.inspect();
  }

  get running(): boolean {
    return this.saved.state === "running";
  }

  status(): UpdateStatus {
    const { lines, ...rest } = this.saved;
    return { supported: true, ...rest, lineCount: this.offset + lines.length, lines: lines.slice(-TAIL_LINES), history: this.history(), reconciler: readReconcilerStatus(this.home, this.now()) };
  }

  /** The status, and a background plan refresh when the plan is older than 30 s and no update runs. */
  statusRefreshing(): UpdateStatus {
    if (!this.running && this.refreshing === null && this.now().getTime() - this.planAt > PLAN_MAX_AGE_MS) this.refreshing = this.refreshPlan().finally(() => (this.refreshing = null));
    return this.status();
  }

  /** One plan read at a time: a caller that arrives while one runs shares it instead of starting a second script. */
  refreshPlan(fresh = false): Promise<void> {
    if (this.running) return Promise.resolve();
    if (this.inflight !== null && fresh) {
      // a read that began before this call may hold stale inventory: wait for it, then read again
      const prior = this.inflight;
      return prior.then(() => this.refreshPlan(false), () => this.refreshPlan(false)).then(() => undefined);
    }
    if (this.inflight === null) this.inflight = this.readPlan().finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async readPlan(): Promise<void> {
    const before = this.saved.state;
    this.saved = { ...this.saved, state: "checking" };
    try {
      const plan = await this.script.plan();
      if (this.running) return; // an update started during the read: its inventory is stale, never overwrite the running state
      this.saved = { ...this.saved, plan, planError: null };
    } catch (error: unknown) {
      if (this.running) return;
      this.saved = { ...this.saved, plan: null, planError: error instanceof Error ? error.message : "The plan failed." };
    }
    this.planAt = this.now().getTime();
    if (this.saved.state === "checking") this.saved = { ...this.saved, state: before === "checking" ? "idle" : before };
  }

  /** Starts the update in the background. Throws when one runs. */
  start(input: UpdateInput, onFinish?: (outcome: UpdateOutcome) => void): UpdateStatus {
    if (this.running) throw new UpdateBusyError("An update is already running on this host.");
    if (!this.owner.acquire()) {
      throw new UpdateBusyError(`Another orch process owns the sandbox update or the lock is unsafe: ${this.owner.diagnostic}`);
    }
    const before = this.saved;
    this.saved = { ...EMPTY, plan: this.saved.plan, state: "running", message: "Updating the sandbox stack.", startedAt: this.now().toISOString() };
    try { this.persist(); } catch (error: unknown) {
      this.saved = before;
      this.owner.release();
      throw error;
    }
    this.offset = 0;
    void this.execute(input).then(onFinish).finally(() => this.owner.release());
    return this.status();
  }

  private async execute(input: UpdateInput): Promise<UpdateOutcome> {
    let result: ScriptResult | null = null;
    const onEvent = (event: ScriptEvent): void => {
      if (event.event === "result") result = event.result;
      else this.push(event.event === "step" ? `== ${event.message}` : event.line);
    };
    try {
      const exit = await this.script.apply({ confirmRunningTasks: input.confirmRunningTasks, ...(input.images === undefined ? {} : { images: input.images }) }, onEvent, this.owner);
      this.finish(result, exit.code, exit.stderr);
    } catch (error: unknown) {
      this.finish(null, 1, error instanceof Error ? error.message : "The update script could not start.");
    }
    const { state, finishedAt, message, rolledBack } = this.saved;
    return { state, finishedAt, message, rolledBack };
  }

  private finish(result: ScriptResult | null, code: number, stderr: string): void {
    const at = this.now().toISOString();
    this.planAt = 0;
    if (result === null) {
      const message = `The update script ended with code ${code} and no result.${stderr === "" ? "" : ` ${stderr}`}`;
      this.settle({ state: "failed", message, stage: "script", fix: "Run bun scripts/update-stack.ts plan in the agent-sandbox checkout and read the error, then press Update again.", rolledBack: false }, at);
      this.record({ at, ok: false, message, stage: "script", fix: null, rolledBack: false, applied: [] });
      return;
    }
    if (!result.ok && result.stage === "guard") {
      this.settle({ state: "blocked", message: result.message, stage: "guard", fix: result.fix, rolledBack: false }, at);
      return;
    }
    this.settle({ state: result.ok ? "done" : "failed", message: result.message, stage: stageOf(result.stage), fix: result.fix, rolledBack: result.rolledBack }, at);
    if (result.applied.length > 0 || !result.ok) this.record({ at, ok: result.ok, message: result.message, stage: stageOf(result.stage), fix: result.fix, rolledBack: result.rolledBack, applied: result.applied.map((entry) => ({ id: entry.id as UpdateHistoryItem["applied"][number]["id"], tag: entry.tag })) });
  }

  private settle(change: Pick<Saved, "state" | "message" | "stage" | "fix" | "rolledBack">, at: string): void {
    this.saved = { ...this.saved, ...change, finishedAt: at };
    this.persist();
  }

  private push(line: string): void {
    this.saved.lines.push(line);
    if (this.saved.lines.length > MAX_LINES) {
      const drop = this.saved.lines.length - MAX_LINES;
      this.saved.lines.splice(0, drop);
      this.offset += drop;
    }
  }

  private history(): UpdateHistoryItem[] {
    try {
      return readFileSync(join(this.dir, "history.jsonl"), "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as UpdateHistoryItem)
        .slice(-HISTORY_LIMIT)
        .reverse();
    } catch {
      return [];
    }
  }

  private record(item: UpdateHistoryItem): void {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(join(this.dir, "history.jsonl"), `${JSON.stringify(item)}\n`);
  }

  private load(): Saved {
    const file = join(this.dir, "state.json");
    if (!existsSync(file)) return { ...EMPTY, lines: [] };
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Saved;
      if (saved.state === "running" || saved.state === "checking") return { ...saved, state: "failed", stage: "script", message: "The server restarted while the update ran. Check the cluster: helm history agent-sandbox -n agent-system.", fix: "Press Update again. It compares the running images with master and continues.", finishedAt: this.now().toISOString() };
      return saved;
    } catch {
      return { ...EMPTY, lines: [] };
    }
  }

  private persist(): void {
    mkdirSync(this.dir, { recursive: true });
    const tmp = join(this.dir, "state.json.tmp");
    writeFileSync(tmp, JSON.stringify(this.saved));
    renameSync(tmp, join(this.dir, "state.json"));
  }
}
