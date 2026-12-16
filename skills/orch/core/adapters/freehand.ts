import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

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

/** The folder Freehand records trust for: the git root of cwd, else cwd itself (freehand/session.py project_key). */
export function freehandProjectKey(cwd: string): string {
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  const top = r.status === 0 ? r.stdout.trim() : "";
  return top || resolve(cwd);
}

/**
 * Mark the node's folder trusted in ~/.freehand/config.json `projects`, so a headless run loads its AGENTS.md
 * and project skills (Freehand 0.1.5 leaves them out of untrusted folders and has no trust-all setting).
 * Keeps every other key. Does nothing when the config does not exist, is not valid JSON, or already trusts it.
 */
export function trustFreehandFolder(cwd: string, env: Env): boolean {
  const home = env.HOME ?? env.USERPROFILE ?? homedir();
  const file = join(home, ".freehand", "config.json");
  if (!existsSync(file)) return false;
  let cfg: Record<string, unknown>;
  try {
    cfg = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return false;
  }
  const key = freehandProjectKey(cwd);
  const projects = cfg.projects && typeof cfg.projects === "object" ? { ...(cfg.projects as Record<string, unknown>) } : {};
  if (projects[key] === "trusted") return false;
  projects[key] = "trusted";
  cfg.projects = projects;
  const tmp = `${file}.orch-${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 1) + "\n");
  renameSync(tmp, file);
  return true;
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
