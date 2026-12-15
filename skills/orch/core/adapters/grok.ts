import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

/**
 * Grok Build CLI `grok` (github.com/xai-org/grok-build, docs/user-guide/14-headless-mode.md and 11-custom-models.md, read 2026-12-15).
 * Headless: `grok -p <prompt> --output-format json` prints one object `{text, stopReason, sessionId, ...}`; an error is
 * `{"type":"error","message":...}` with a non-zero exit. Resume: `-r <session id>`. `--model` picks the model.
 * Hub route: a `[model.<name>]` entry with `base_url` and `env_key` (chat_completions, the OpenAI-compatible protocol),
 * injected as the inline JSON overlay `GROK_CONFIG` so no file changes. The key stays in the env var, never in the overlay.
 */
export const GROK_HUB_MODEL = "llm-hub";

interface GrokJson { type?: string; text?: string; message?: string; sessionId?: string }

export function grokResponse(stdout: string): GrokJson | null {
  const text = stdout.trim();
  if (!text.startsWith("{")) return null;
  try { return JSON.parse(text); } catch {}
  // streaming runs or stderr noise: use the last line that parses as an object
  for (const line of text.split("\n").reverse()) {
    try { const v = JSON.parse(line); if (v && typeof v === "object") return v; } catch {}
  }
  return null;
}

export function grokSessionId(stdout: string): string | null {
  const id = grokResponse(stdout)?.sessionId;
  return typeof id === "string" && id !== "" ? id : null;
}

/** Splits `--model <slug>` / `-m <slug>` out of args. */
function takeModel(args: string[]): { model: string; rest: string[] } {
  const rest: string[] = [];
  let model = "";
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === "--model" || args[i] === "-m") && i + 1 < args.length) { model = args[i + 1]!; i++; continue; }
    rest.push(args[i]!);
  }
  return { model, rest };
}

/** The hub as the `llm-hub` model, when `LLM_HUB_V1_URL` is set and the caller did not set its own `GROK_CONFIG`. */
function hubArgs(args: string[], env: Env): string[] {
  const { model, rest } = takeModel(args);
  if (!env.LLM_HUB_V1_URL || env.GROK_CONFIG) return model ? ["--model", model, ...rest] : rest;
  env.LLM_HUB_KEY ||= "llm-hub";
  env.GROK_CONFIG = JSON.stringify({
    model: { [GROK_HUB_MODEL]: { model: model || "hub/smart-auto-balance", base_url: env.LLM_HUB_V1_URL, env_key: "LLM_HUB_KEY", api_backend: "chat_completions", name: "llm-hub" } },
  });
  return ["--model", GROK_HUB_MODEL, ...rest];
}

export function grokCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  const resume = env.ORCH_RESUME_SESSION && !args.includes("-r") && !args.includes("--resume") && !args.includes("-c") ? ["-r", env.ORCH_RESUME_SESSION] : [];
  return {
    binary: "grok",
    argv: ["-p", prompt, "--output-format", "json", ...resume, ...hubArgs(args, env)],
    env,
    capture: true,
    transformOutput: (stdout) => {
      const r = grokResponse(stdout);
      return r === null ? stdout : (r.text ?? r.message ?? "");
    },
    errorOnOutput: (stdout) => grokResponse(stdout)?.type === "error",
  };
}
