import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";
import { realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, sep } from "node:path";

/** Microsoft Freehand (https://github.com/microsoft/FreeHand, docs/usage.md "Headless runs", read 2026-12-15). */
export const FREEHAND_CONTAINER_VAR = "ORCH_FREEHAND_CONTAINER";
/** Set by orch when the profile (freehand_host_ok) or settings.freehand_host_ok allows a host run. */
export const FREEHAND_HOST_OK_VAR = "ORCH_FREEHAND_HOST_OK";
/** Exit code when orch refuses to start Freehand on a host (the shell's "cannot execute" code). */
export const FREEHAND_REFUSED_RC = 126;

/** Freehand has no sandbox and asks nothing before a command runs, so orch starts it only inside a container. */
export function freehandRefusal(env: Env): string | null {
  if (env[FREEHAND_CONTAINER_VAR] === "1" || env[FREEHAND_HOST_OK_VAR] === "1") return null;
  return `adapter_freehand: refused: Freehand has no sandbox and no approval prompt, so it runs only inside a container. Set ${FREEHAND_CONTAINER_VAR}=1 when the process runs in one (the agent-sandbox worker sets it), or set freehand_host_ok: true on the profile or in settings to allow host runs.\n`;
}

/** Set by freehandHubSession when the hub answers on its session path: the job's llm-hub session id. */
export const FREEHAND_HUB_SESSION_VAR = "ORCH_FREEHAND_HUB_SESSION";
/** The job-dir file that keeps the llm-hub session id, so the cost can be read again later. */
export const HUB_SESSION_FILE = "hub_session";
const HUB_TIMEOUT_MS = 2000;

/** The hub origin: LLM_HUB_V1_URL without the trailing /v1. */
export function hubOrigin(v1: string): string {
  return v1.replace(/\/+$/, "").replace(/\/v1$/, "");
}

/** The llm-hub session id of a job: the job id, cut to the hub's charset ([A-Za-z0-9._-]) and 128 chars. "" when none. */
export function hubSessionId(jobDir: string | undefined): string {
  const base = (jobDir ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
  return base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 128);
}

const hubHeaders = (env: Env): Record<string, string> => (env.LLM_HUB_KEY ? { Authorization: `Bearer ${env.LLM_HUB_KEY}` } : {});

/**
 * Probes GET <hub>/s/<sid>/v1/models. On 200 the run goes through the session path (the hub then tracks this job's
 * cost) and the sid goes to the env and the job dir. An older hub without session paths keeps the plain URL.
 */
export async function freehandHubSession(env: Env, timeoutMs = HUB_TIMEOUT_MS): Promise<string | null> {
  const sid = hubSessionId(env.ORCH_JOB_DIR);
  if (!env.LLM_HUB_V1_URL || sid === "") return null;
  try {
    const res = await fetch(`${hubOrigin(env.LLM_HUB_V1_URL)}/s/${sid}/v1/models`, { headers: hubHeaders(env), signal: AbortSignal.timeout(timeoutMs) });
    if (res.status !== 200) { await res.body?.cancel().catch(() => {}); return null; }
    // An older hub answers unknown paths with its web UI (200, HTML): only a JSON model list means session paths work.
    const body = await res.json().catch(() => null) as { data?: unknown } | null;
    if (!Array.isArray(body?.data)) return null;
  } catch {
    return null;
  }
  env[FREEHAND_HUB_SESSION_VAR] = sid;
  try { writeFileSync(join(env.ORCH_JOB_DIR!, HUB_SESSION_FILE), `${sid}\n`); } catch {}
  return sid;
}

/** The hub as an OpenAI-compatible provider, unless the caller names a provider itself. */
function hubArgs(args: string[], env: Env): string[] {
  if (!env.LLM_HUB_V1_URL || args.includes("--provider")) return [];
  env.LLM_HUB_KEY ||= "llm-hub";
  const sid = env[FREEHAND_HUB_SESSION_VAR];
  const base = sid ? `${hubOrigin(env.LLM_HUB_V1_URL)}/s/${sid}/v1` : env.LLM_HUB_V1_URL;
  return ["--provider", "openai-chat", "--api-base", base, "--api-key-env", "LLM_HUB_KEY"];
}

/** The cost the hub recorded for one session (GET /api/sessions/by-id/<sid>), or null when it has none. */
export async function hubSessionCost(env: Env, sid: string, timeoutMs = HUB_TIMEOUT_MS): Promise<number | null> {
  if (!env.LLM_HUB_V1_URL || sid === "") return null;
  try {
    const res = await fetch(`${hubOrigin(env.LLM_HUB_V1_URL)}/api/sessions/by-id/${encodeURIComponent(sid)}?range=7d`, { headers: hubHeaders(env), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const usd = ((await res.json()) as { summary?: { cost_usd?: unknown } })?.summary?.cost_usd;
    return typeof usd === "number" && Number.isFinite(usd) && usd >= 0 ? usd : null;
  } catch {
    return null;
  }
}

interface FreehandUsage { model_calls?: number; tool_calls?: number; input_tokens?: number; cached_tokens?: number; cache_write_tokens?: number; output_tokens?: number; cost_usd?: number }
interface FreehandResult {
  status?: string;
  summary?: string;
  session?: string;
  model?: string;
  usage?: FreehandUsage;
  run_usage?: FreehandUsage;
  error_code?: string;
}

interface FreehandEvent extends FreehandResult {
  type?: string;
  resumed?: boolean;
  delta?: string;
  name?: string;
  args?: Record<string, unknown>;
  result?: string;
  exit_code?: number;
  duration_s?: number;
  killed?: boolean;
  reason_code?: string;
  layer?: string;
  attempt?: number;
  wait_s?: number;
}
type Price = { input?: number; output?: number; cache_read?: number; cache_write?: number };
export interface FreehandUsageDeps {
  /** The hub's per-session cost; null when the hub has none. */
  sessionCost?: (sid: string) => Promise<number | null>;
  /** The hub catalog price (USD per 1M tokens) of a model id; null when unknown. */
  price?: (model: string) => Promise<Price | null>;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** The catalog price of a model through orchHubModelEntry; tries the id as given, then without its provider prefix. */
async function catalogPrice(env: Env, model: string): Promise<Price | null> {
  const { hubModelList, orchHubModelEntry } = await import("./spawn.ts");
  const { orchHome } = await import("../state/home.ts");
  const hub = await hubModelList(env, orchHome(env as NodeJS.ProcessEnv)).catch(() => null);
  for (const id of [model, model.replace(/^[^/]+\//, "")]) {
    const cost = orchHubModelEntry(id, hub).cost as Price | undefined;
    if (cost) return cost;
  }
  return null;
}

/**
 * usage.json for a `--json` run, in the claude adapter's shape. FreeHand's input_tokens include the cached ones.
 * USD source, first that answers: the llm-hub session cost, FreeHand's cost_usd, tokens x hub catalog price, else 0 "unknown".
 */
export async function freehandUsage(stdout: string, env: Env, deps: FreehandUsageDeps = {}): Promise<Record<string, unknown> | null> {
  const result = freehandResult(stdout);
  // Resumed sessions include previous nodes in usage. Older releases only send the cumulative field.
  const resumed = stdout.split("\n", 1).some((line) => {
    try {
      const first = JSON.parse(line);
      return first?.type === "session" && first.resumed === true;
    } catch { return false; }
  });
  if (resumed && result?.usage && !result.run_usage) {
    // Older FreeHand binds resumed requests to the original API base and reports only session totals.
    // Keep the session totals but also give the claude shape (usd + tokens): without "usd" the sync and
    // `node cost` readers drop the file and `run retro` shows no cost. usage_scope marks it as an overcount.
    const s = result.usage;
    const cached = num(s.cached_tokens);
    const written = num(s.cache_write_tokens);
    const t = { input_tokens: Math.max(0, num(s.input_tokens) - cached - written), output_tokens: num(s.output_tokens), cache_read_tokens: cached, cache_creation_tokens: written };
    const m = typeof result.model === "string" ? result.model : "";
    const usd = num(s.cost_usd);
    return { usd, cost_basis: "unknown", usage_scope: "session", session_usage: s, ...t, models: m === "" ? [] : [{ model: m, usd, ...t }] };
  }
  const u = result?.run_usage ?? result?.usage;
  if (!result || !u || typeof u !== "object") return null;
  const cached = num(u.cached_tokens);
  const written = num(u.cache_write_tokens);
  const tokens = { input_tokens: Math.max(0, num(u.input_tokens) - cached - written), output_tokens: num(u.output_tokens), cache_read_tokens: cached, cache_creation_tokens: written };
  const model = typeof result.model === "string" ? result.model : "";
  let usd = 0;
  let basis = "unknown";
  const sid = env[FREEHAND_HUB_SESSION_VAR] ?? "";
  const hubUsd = sid && !resumed ? await (deps.sessionCost ?? ((s) => hubSessionCost(env, s)))(sid).catch(() => null) : null;
  if (hubUsd !== null) [usd, basis] = [hubUsd, "llm-hub"];
  else if (num(u.cost_usd) > 0) [usd, basis] = [num(u.cost_usd), "freehand"];
  else if (model !== "" && env.LLM_HUB_V1_URL) {
    const p = await (deps.price ?? ((m) => catalogPrice(env, m)))(model).catch(() => null);
    if (p) {
      const t = tokens;
      usd = (t.input_tokens * num(p.input) + t.output_tokens * num(p.output) + t.cache_read_tokens * num(p.cache_read) + t.cache_creation_tokens * num(p.cache_write)) / 1_000_000;
      basis = "hub-catalog";
    }
  }
  return { usd, cost_basis: basis, ...tokens, models: model === "" ? [] : [{ model, usd, ...tokens }] };
}

/** The last `result` event of a `--json` run, or null when there is none. */
export function freehandResult(stdout: string): FreehandResult | null {
  let found: FreehandResult | null = null;
  for (const line of stdout.split("\n")) {
    try {
      const event = JSON.parse(line);
      if (event?.type === "result") found = event;
    } catch {}
  }
  return found;
}

/** The session id `--resume` takes: the `result` event's `session` is the session folder path, the id is its last part. */
export function freehandSessionId(session: string): string {
  return session.split(/[\\/]/).filter(Boolean).pop() ?? session;
}

export const FREEHAND_EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"] as const;

/** `--resume <id>` from `$ORCH_RESUME_SESSION` and `--effort <level>` from `$ORCH_CHAT_EFFORT`, unless the caller passes them. */
function sessionArgs(args: string[], env: Env): string[] {
  const resume = env.ORCH_RESUME_SESSION && !args.includes("--resume") && !args.includes("-c") ? ["--resume", freehandSessionId(env.ORCH_RESUME_SESSION)] : [];
  const effort = env.ORCH_CHAT_EFFORT;
  const known = effort && (FREEHAND_EFFORTS as readonly string[]).includes(effort) && !args.includes("--effort");
  return [...resume, ...(known ? ["--effort", effort] : [])];
}

/** Headless run: `freehand -p <task> --json`. stdout is reduced to the final summary; the raw events go to the stream file. */
export function freehandCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  return {
    binary: "freehand",
    argv: ["-p", prompt, "--json", ...hubArgs(args, env), ...sessionArgs(args, env), ...args],
    env,
    capture: true,
    transformOutput: (stdout) => freehandResult(stdout)?.summary ?? stdout,
    usage: (stdout) => freehandUsage(stdout, env),
    liveLines: freehandLive(),
  };
}



/**
 * Freehand loads AGENTS.md and project skills only for a git root marked "trusted" in $FREEHAND_HOME/config.json
 * `projects` (freehand/session.py set_trust). Orch nodes run in orch's own worktrees (fresh git roots), so orch marks
 * the node's git root trusted before the run. Same lock file (config.lock, flock) and read-modify-write as Freehand;
 * other keys are kept, a symlinked config.json is written through to its target, and a trusted root is left alone.
 */
const TRUST_PY = String.raw`
import fcntl, json, os, sys, uuid
home, root = sys.argv[1], sys.argv[2]
os.makedirs(home, exist_ok=True)
cfg = os.path.realpath(os.path.join(home, "config.json"))
with open(os.path.join(home, "config.lock"), "a+") as lk:
    fcntl.flock(lk, fcntl.LOCK_EX)
    try:
        data = json.load(open(cfg, encoding="utf-8")) if os.path.exists(cfg) else {}
    except ValueError:
        sys.exit("config.json is not valid JSON; left unchanged")
    if not isinstance(data, dict):
        sys.exit("config.json is not an object; left unchanged")
    projects = data.get("projects") if isinstance(data.get("projects"), dict) else {}
    if projects.get(root) == "trusted":
        sys.exit(0)
    data["projects"] = {**projects, root: "trusted"}
    tmp = os.path.join(os.path.dirname(cfg), "." + os.path.basename(cfg) + "." + str(os.getpid()) + "." + uuid.uuid4().hex[:6] + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(json.dumps(data, indent=1, ensure_ascii=False) + "\n")
    os.replace(tmp, cfg)
    print("trusted " + root)
`;

function gitRoot(cwd: string): string | null {
  const r = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], { cwd, stdout: "pipe", stderr: "ignore" });
  const root = r.exitCode === 0 ? r.stdout.toString().trim() : "";
  return root ? realpathSync(root) : null;
}

/** The git root to trust: only an orch node's cwd whose git root lies under the orch home (a worktree orch made). */
export function freehandTrustRoot(cwd: string, env: Env): string | null {
  if (!env.ORCH_NODE_ID) return null;
  const root = gitRoot(cwd);
  if (!root) return null;
  let orchHome: string;
  try { orchHome = realpathSync(env.HARNESS_ORCH_HOME || join(env.HOME || homedir(), ".harness-orch")); } catch { return null; }
  return root === orchHome || root.startsWith(orchHome + sep) ? root : null;
}

/** Marks the node's git root trusted for Freehand. Returns a message for the log, or null when nothing was done. */
export function freehandTrust(cwd: string, env: Env): string | null {
  const root = freehandTrustRoot(cwd, env);
  if (!root) return null;
  const home = env.FREEHAND_HOME || join(env.HOME || homedir(), ".freehand");
  const r = Bun.spawnSync([env.ORCH_PYTHON || "python3", "-c", TRUST_PY, home, root], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) return `adapter_freehand: could not trust ${root}: ${r.stderr.toString().trim()}\n`;
  const said = r.stdout.toString().trim();
  return said ? `adapter_freehand: ${said} in ${join(home, "config.json")}\n` : null;
}

const clip = (text: string, max: number): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
};

/**
 * Turns the `freehand -p --json` event stream into readable node-log lines while it runs: the model text, each tool call
 * and the start of its result, and the final usage. Text deltas are joined and flushed at the next tool, turn or end.
 * Without it a captured run shows nothing until the process exits.
 */
export function freehandLive(): (chunk: string) => string[] {
  let buffer = "";
  let text = "";
  let resumed = false;
  const flush = (out: string[]): void => {
    if (text.trim() !== "") out.push(`▸ ${text.trim()}`);
    text = "";
  };
  return (chunk) => {
    const out: string[] = [];
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = chunk === "" ? "" : (lines.pop() ?? "");
    if (chunk === "" && lines.length === 0) flush(out);
    for (const line of lines) {
      let event: FreehandEvent;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (!event || typeof event !== "object") continue;
      if (event.type === "session") resumed = event.resumed === true;
      else if (event.type === "text") text += event.delta ?? "";
      else if (event.type === "tool_start") {
        flush(out);
        const args = event.args ?? {};
        const what = String(args.command ?? args.path ?? args.file_path ?? args.pattern ?? args.description ?? JSON.stringify(args));
        out.push(`$ ${event.name ?? "tool"}: ${clip(what, 200)}`);
      } else if (event.type === "tool_end") {
        const details = [];
        if (Number.isInteger(event.exit_code)) details.push(`Exit code ${event.exit_code}`);
        if (event.killed) details.push("killed");
        if (Number.isFinite(event.duration_s)) details.push(`${event.duration_s}s`);
        const prefix = details.length ? `[${details.join(", ")}] ` : "";
        out.push(`  ${prefix}${clip(String(event.result ?? ""), 160)}`);
      } else if (event.type === "retry") {
        flush(out);
        const reason = event.reason_code ?? event.layer ?? event.status ?? "unknown";
        out.push(`retry ${event.attempt ?? "?"} (${reason}) in ${event.wait_s ?? "?"}s`);
      } else if (event.type === "result") {
        flush(out);
        const u = event.run_usage ?? event.usage ?? {};
        if (event.error_code) out.push(`FreeHand error: ${event.error_code}`);
        if (resumed && !event.run_usage) {
          out.push(`done (${event.status ?? "?"}): per-run usage unavailable`);
          continue;
        }
        out.push(`done (${event.status ?? "?"}): ${u.model_calls ?? 0} model calls, ${u.tool_calls ?? 0} tool calls, ${u.input_tokens ?? 0} in, ${u.output_tokens ?? 0} out`);
      }
    }
    if (chunk === "") flush(out);
    return out;
  };
}
