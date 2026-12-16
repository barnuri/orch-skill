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
  };
}
