import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeAtomic } from "../../files/atomic-write";
import {
  type AttemptRecord,
  type ComboState,
  classifyProof,
  comboId,
  type RouteCandidate,
  sanitizeReason,
  validateSelection,
} from "../../../shared/route-sanity";

export class RouteSanityBusyError extends Error {}
export class RouteSanityInputError extends Error {}

export interface ProbeProof {
  readonly actualModel?: string | null;
  readonly toolUseOk?: boolean;
}
/** Runs the small isolated tool-use task through one combo. Must never open a PR or write a repo. */
export type Probe = (combo: RouteCandidate, signal: AbortSignal) => Promise<ProbeProof | null>;

export interface RouteSanityOptions {
  readonly home: string;
  readonly discover: () => Promise<readonly RouteCandidate[]> | readonly RouteCandidate[];
  readonly probe: Probe;
  readonly now?: () => number;
  readonly concurrency?: number;
}

export interface Preview {
  readonly combos: readonly RouteCandidate[];
  readonly callCount: number;
}

/** Persisted in `<home>/sandbox/route-sanity.json` (server-written). One batch runs at a time. */
export class RouteSanityService {
  private readonly file: string;
  private controller: AbortController | null = null;
  private running: Promise<void> | null = null;
  private starting = false;

  constructor(private readonly options: RouteSanityOptions) {
    this.file = join(options.home, "sandbox", "route-sanity.json");
  }

  /** Every discovered combo, with its persisted state. Unavailable combos keep their reason. */
  async list(): Promise<{ candidate: RouteCandidate; state: ComboState }[]> {
    const candidates = await this.options.discover();
    // Read after the slow discovery, so a result recorded meanwhile is not missed.
    const saved = this.read();
    return candidates.map((candidate) => {
      const id = comboId(candidate);
      return { candidate, state: saved[id] ?? { id, lastVerifiedSuccess: null, latestAttempt: null } };
    });
  }

  async preview(ids: unknown): Promise<Preview> {
    const combos = await this.resolve(ids);
    return { combos, callCount: combos.length };
  }

  /** Validates, then starts the batch and returns at once. Throws when a batch already runs. */
  async start(ids: unknown): Promise<Preview> {
    // Claim the slot before the first await: two concurrent starts cannot both pass the guard.
    if (this.running !== null || this.starting)
      throw new RouteSanityBusyError("a route sanity batch is already running");
    this.starting = true;
    let combos: RouteCandidate[];
    try {
      combos = await this.resolve(ids);
    } finally {
      this.starting = false;
    }
    if (this.running !== null) throw new RouteSanityBusyError("a route sanity batch is already running");
    const controller = new AbortController();
    this.controller = controller;
    this.running = this.runAll(combos, controller.signal).finally(() => {
      this.running = null;
      this.controller = null;
    });
    return { combos, callCount: combos.length };
  }

  cancel(): boolean {
    if (this.controller === null) return false;
    this.controller.abort();
    return true;
  }

  isRunning(): boolean {
    return this.running !== null || this.starting;
  }

  async idle(): Promise<void> {
    await this.running;
  }

  private async resolve(ids: unknown): Promise<RouteCandidate[]> {
    const known = new Map((await this.options.discover()).map((c) => [comboId(c), c] as const));
    const check = validateSelection(ids, known);
    if (!check.ok) throw new RouteSanityInputError(check.error);
    return check.ids.map((id) => known.get(id) as RouteCandidate);
  }

  private async runAll(combos: readonly RouteCandidate[], signal: AbortSignal): Promise<void> {
    const queue = [...combos];
    const worker = async (): Promise<void> => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        if (signal.aborted)
          this.record(next, { result: "cancelled", actualModel: null, reason: "cancelled before start" });
        else await this.runOne(next, signal);
      }
    };
    const width = Math.max(1, Math.min(this.options.concurrency ?? 2, 4));
    await Promise.all(Array.from({ length: Math.min(width, combos.length) }, worker));
  }

  private async runOne(combo: RouteCandidate, signal: AbortSignal): Promise<void> {
    try {
      const proof = await this.options.probe(combo, signal);
      if (signal.aborted) return this.record(combo, { result: "cancelled", actualModel: null, reason: "cancelled" });
      const { result, reason } = classifyProof(combo.model, proof);
      this.record(combo, { result, actualModel: proof?.actualModel ?? null, reason });
    } catch (error: unknown) {
      const cancelled = signal.aborted;
      this.record(combo, {
        result: cancelled ? "cancelled" : "failed",
        actualModel: null,
        reason: cancelled ? "cancelled" : sanitizeReason(error instanceof Error ? error.message : "probe failed"),
      });
    }
  }

  private record(combo: RouteCandidate, outcome: Omit<AttemptRecord, "at">): void {
    const at = new Date((this.options.now ?? Date.now)()).toISOString();
    const id = comboId(combo);
    const all = this.read();
    const attempt: AttemptRecord = {
      at,
      ...outcome,
      reason: sanitizeReason(outcome.reason),
      actualModel: outcome.actualModel === null ? null : sanitizeReason(outcome.actualModel),
    };
    const previous = all[id]?.lastVerifiedSuccess ?? null;
    const state: ComboState = {
      id,
      lastVerifiedSuccess: attempt.result === "success" ? at : previous,
      latestAttempt: attempt,
    };
    mkdirSync(dirname(this.file), { recursive: true });
    writeAtomic(this.options.home, this.file, new TextEncoder().encode(JSON.stringify({ ...all, [id]: state })));
  }

  private read(): Record<string, ComboState> {
    if (!existsSync(this.file)) return {};
    try {
      return JSON.parse(readFileSync(this.file, "utf8")) as Record<string, ComboState>;
    } catch {
      return {};
    }
  }
}
