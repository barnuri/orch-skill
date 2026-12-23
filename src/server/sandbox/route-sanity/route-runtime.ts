import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RouteCandidate } from "../../../shared/route-sanity";
import { buildCandidates, defaultSources, type SourceReader } from "./route-discovery";
import { hostProbe } from "./route-host-probe";
import type { Probe, ProbeProof } from "./route-sanity-service";

export const PROBE_TIMEOUT_MS = 120_000;
const KILL_GRACE_MS = 2_000;

export interface RunnerInput {
  readonly combo: RouteCandidate;
  readonly cwd: string;
  readonly prompt: string;
  readonly env: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
}
/** Runs one pinned harness call. `actualModel` must come from the provider side (hub log or response), never from the model's own words. */
export type Runner = (input: RunnerInput) => Promise<{ readonly actualModel: string | null } | null>;

export interface RouteRuntimeDeps {
  readonly sources?: SourceReader;
  /** Test seam for the budget and hub reads. Default: global fetch. */
  readonly fetcher?: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runner?: Runner;
  readonly timeoutMs?: number;
}

export interface RouteRuntime {
  discover: () => Promise<readonly RouteCandidate[]>;
  probe: Probe;
}

export function createRouteRuntime(home: string, deps: RouteRuntimeDeps = {}): RouteRuntime {
  const sources = deps.sources ?? defaultSources(home, deps.env, deps.fetcher);
  const runner = deps.runner;
  const timeoutMs = deps.timeoutMs ?? PROBE_TIMEOUT_MS;

  const discover = async (): Promise<readonly RouteCandidate[]> => buildCandidates(await sources());

  const probe: Probe = async (combo, signal): Promise<ProbeProof | null> => {
    if (!combo.free) return null;
    if (combo.unavailableReason !== null) return null;
    if (signal.aborted) return null;
    if (runner === undefined)
      return hostProbe(home, combo, signal, { env: deps.env, fetcher: deps.fetcher, timeoutMs });
    const dir = mkdtempSync(join(tmpdir(), "route-sanity-"));
    const nonce = crypto.randomUUID();
    const proofFile = join(dir, "proof.txt");
    const inner = new AbortController();
    const onAbort = () => inner.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => inner.abort(), timeoutMs);
    try {
      const run = runner({
        combo,
        cwd: dir,
        prompt: `Use your file-write tool to create proof.txt in the current directory containing exactly: ${nonce}`,
        env: { HARNESS_ROUTE_PIN: combo.model, HARNESS_NO_FALLBACK: "1" },
        signal: inner.signal,
      });
      const aborted = new Promise<null>((resolve) =>
        inner.signal.addEventListener("abort", () => setTimeout(() => resolve(null), KILL_GRACE_MS), { once: true }),
      );
      const result = await Promise.race([run, aborted]);
      if (result === null || signal.aborted) return null;
      // Independent proof: the file exists on disk with the nonce (the model's words are not trusted).
      const toolUseOk = existsSync(proofFile) && readFileSync(proofFile, "utf8").trim() === nonce;
      return { actualModel: result.actualModel, toolUseOk };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      inner.abort();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  return { discover, probe };
}
