import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";
import { realpathSync } from "node:fs";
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

/** The hub as an OpenAI-compatible provider, unless the caller names a provider itself. */
function hubArgs(args: string[], env: Env): string[] {
  if (!env.LLM_HUB_V1_URL || args.includes("--provider")) return [];
  env.LLM_HUB_KEY ||= "llm-hub";
  return ["--provider", "openai-chat", "--api-base", env.LLM_HUB_V1_URL, "--api-key-env", "LLM_HUB_KEY"];
}

interface FreehandResult { status?: string; summary?: string; session?: string; model?: string; usage?: unknown }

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
      let event: { type?: string; delta?: string; name?: string; args?: Record<string, unknown>; result?: string; summary?: string; status?: string; usage?: Record<string, number> };
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === "text") text += event.delta ?? "";
      else if (event.type === "tool_start") {
        flush(out);
        const args = event.args ?? {};
        const what = String(args.command ?? args.path ?? args.file_path ?? args.pattern ?? args.description ?? JSON.stringify(args));
        out.push(`$ ${event.name ?? "tool"}: ${clip(what, 200)}`);
      } else if (event.type === "tool_end") out.push(`  ${clip(String(event.result ?? ""), 160)}`);
      else if (event.type === "result") {
        flush(out);
        const u = event.usage ?? {};
        out.push(`done (${event.status ?? "?"}): ${u.model_calls ?? 0} model calls, ${u.tool_calls ?? 0} tool calls, ${u.input_tokens ?? 0} in, ${u.output_tokens ?? 0} out`);
      }
    }
    if (chunk === "") flush(out);
    return out;
  };
}
