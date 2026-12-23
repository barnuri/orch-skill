import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  FREEHAND_CONTAINER_VAR,
  FREEHAND_HUB_SESSION_VAR,
  freehandCommand,
  hubOrigin,
} from "../../../../skills/orch/core/adapters/freehand";
import type { Runner, RunnerInput } from "./route-runtime";

export const MAX_OUTPUT_BYTES = 256 * 1024;
const KILL_AFTER_ABORT_MS = 1_000;
/** After the child exits or is aborted, a grandchild may still hold the pipe open: stop reading after this. */
const DRAIN_AFTER_STOP_MS = 200;

/** Signals the child's whole process group (grandchildren included), falling back to the child alone. */
function killTree(proc: SpawnedProcess, signal: NodeJS.Signals): void {
  if (proc.pid !== undefined) {
    try {
      process.kill(-proc.pid, signal);
      return;
    } catch {
      /* group already gone */
    }
  }
  try {
    proc.kill(signal);
  } catch {
    /* already exited */
  }
}

export interface SpawnedProcess {
  readonly stdout: ReadableStream<Uint8Array> | null;
  readonly stderr: ReadableStream<Uint8Array> | null;
  readonly exited: Promise<number>;
  /** Set when the child leads its own process group: kill(-pid) then reaches grandchildren too. */
  readonly pid?: number;
  kill(signal?: number | NodeJS.Signals): void;
}
export type SpawnFn = (argv: string[], opts: { cwd: string; env: Record<string, string> }) => SpawnedProcess;

export interface RunnerDeps {
  /** Environment to read the hub address and PATH from. Default process.env. Nothing else is passed on. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly spawn?: SpawnFn;
  /** Binary per harness. Default: the harness name, found on PATH. */
  readonly binaries?: Readonly<Record<string, string>>;
  /** The model the hub recorded for one run-specific session id. Trusted telemetry. null = none. */
  readonly hubSessionModel?: (hubV1Url: string, sid: string, signal: AbortSignal) => Promise<string | null>;
  readonly maxOutputBytes?: number;
}

const defaultSpawn: SpawnFn = (argv, opts) =>
  Bun.spawn(argv, { cwd: opts.cwd, env: opts.env, stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true });

/** Reads at most `max` bytes, then cancels the stream. */
async function readBounded(
  stream: ReadableStream<Uint8Array> | null,
  max: number,
  stop: Promise<void>,
): Promise<string> {
  if (stream === null) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < max) {
      const r = await Promise.race([reader.read(), stop.then(() => null)]);
      if (r === null || r.done) break;
      const { value } = r;
      chunks.push(value.subarray(0, max - size));
      size += chunks[chunks.length - 1]!.length;
    }
  } catch {
    /* stream closed by kill */
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The hub's own record of which model served this session id. The prompt and the requested model are never used. */
export async function fetchHubSessionModel(hubV1Url: string, sid: string, signal: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch(`${hubOrigin(hubV1Url)}/api/sessions/by-id/${encodeURIComponent(sid)}?range=7d`, {
      signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { summary?: { models?: unknown } };
    const models = body?.summary?.models;
    if (!Array.isArray(models)) return null;
    const names = new Set<string>();
    for (const m of models) {
      const name =
        typeof m === "string"
          ? m
          : ((m as { model?: unknown; id?: unknown } | null)?.model ?? (m as { id?: unknown } | null)?.id);
      if (typeof name === "string" && name !== "") names.add(name);
    }
    return names.size === 1 ? [...names][0]! : null; // several models = a fallback happened: nothing proven
  } catch {
    return null;
  }
}

/** OpenCode event stream: the model of the assistant messages that this run's own process printed. One model only. */
export function opencodeStreamModel(stdout: string): string | null {
  const names = new Set<string>();
  for (const line of stdout.split("\n")) {
    if (!line.trim().startsWith("{")) continue;
    try {
      const e = JSON.parse(line);
      const info = e?.part?.model ?? e?.properties?.info ?? e?.info;
      const provider = info?.providerID ?? e?.part?.providerID;
      const id = info?.modelID ?? e?.part?.modelID;
      if (typeof id === "string" && id !== "")
        names.add(typeof provider === "string" && provider !== "" ? `${provider}/${id}` : id);
    } catch {
      /* not an event */
    }
  }
  return names.size === 1 ? [...names][0]! : null;
}

/** Why a route cannot run here, or null when it is supported. Exported for tests. */
export function rejectRoute(
  combo: RunnerInput["combo"],
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (!combo.free) return "not a free route";
  if (combo.host !== "local") return `host ${combo.host} is not the sandbox host`;
  if (env[FREEHAND_CONTAINER_VAR] !== "1") return "not running on the target sandbox host";
  if (combo.route === "hub" && combo.harness === "freehand") return env.LLM_HUB_V1_URL ? null : "no hub address";
  if (combo.route === "native" && combo.harness === "opencode") return null;
  return `unsupported route ${combo.route}/${combo.harness}`;
}

export function createPinnedRunner(deps: RunnerDeps = {}): Runner {
  const base = deps.env ?? process.env;
  const spawn = deps.spawn ?? defaultSpawn;
  const max = deps.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  const sessionModel = deps.hubSessionModel ?? fetchHubSessionModel;

  return async (input) => {
    const { combo, cwd, prompt, signal } = input;
    if (signal.aborted || rejectRoute(combo, base) !== null) return null;
    const hubUrl = base.LLM_HUB_V1_URL ?? "";
    const sid = `rs-${crypto.randomUUID()}`;
    const jobDir = join(cwd, ".job", sid);
    mkdirSync(jobDir, { recursive: true });
    // Minimal env: no provider keys, no user home, no orch home of the host.
    const env: Record<string, string> = {
      PATH: base.PATH ?? "/usr/bin:/bin",
      HOME: cwd,
      TMPDIR: cwd,
      HARNESS_ORCH_HOME: join(cwd, ".orch-home"),
      [FREEHAND_CONTAINER_VAR]: "1",
      ...input.env,
    };
    let argv: string[];
    if (combo.route === "hub") {
      env.FREEHAND_HOME = join(cwd, ".freehand");
      env.LLM_HUB_V1_URL = hubUrl;
      env.LLM_HUB_KEY = base.LLM_HUB_KEY ?? "llm-hub";
      env.ORCH_JOB_DIR = jobDir;
      env[FREEHAND_HUB_SESSION_VAR] = sid;
      const cmd = freehandCommand(prompt, ["--model", combo.model], env);
      argv = [deps.binaries?.freehand ?? cmd.binary, ...cmd.argv];
    } else {
      argv = [
        deps.binaries?.opencode ?? "opencode",
        "run",
        "--format",
        "json",
        "-m",
        `opencode/${combo.model}`,
        prompt,
      ];
    }
    const proc = spawn(argv, { cwd, env });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    // `stop` resolves shortly after abort or child exit, so a pipe held open by a grandchild cannot hang the reads.
    let stopNow: () => void = () => {};
    const stop = new Promise<void>((r) => {
      stopNow = r;
    });
    const stopSoon = () => void setTimeout(stopNow, DRAIN_AFTER_STOP_MS);
    void proc.exited.then(stopSoon, stopSoon);
    const onAbort = () => {
      killTree(proc, "SIGTERM");
      killTimer = setTimeout(() => killTree(proc, "SIGKILL"), KILL_AFTER_ABORT_MS);
      stopSoon();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    try {
      const [stdout, , code] = await Promise.all([
        readBounded(proc.stdout, max, stop),
        readBounded(proc.stderr, max, stop),
        proc.exited,
      ]);
      if (signal.aborted || code !== 0) return null;
      const actualModel = combo.route === "hub" ? await sessionModel(hubUrl, sid, signal) : opencodeStreamModel(stdout);
      return { actualModel };
    } catch {
      return null;
    } finally {
      clearTimeout(killTimer);
      signal.removeEventListener("abort", onAbort);
      stopNow();
      killTree(proc, "SIGKILL");
    }
  };
}

/** The runner that route-runtime.ts takes as `deps.runner`. */
export const runPinnedRoute: Runner = createPinnedRunner();
