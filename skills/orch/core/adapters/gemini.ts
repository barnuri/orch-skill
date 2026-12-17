import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

/**
 * Gemini CLI (geminicli.com/docs/cli/headless, read 2026-12-15): `gemini -p <prompt> --output-format json`
 * prints one object `{response, stats, error?}`. Resume: `--resume <id>`. `--model` picks the model.
 * Gemini CLI speaks only the Gemini API (`GOOGLE_GEMINI_BASE_URL`), so it has no llm-hub route.
 */
interface GeminiJson { response?: string; error?: { message?: string } | null; session_id?: string }

export function geminiResponse(stdout: string): GeminiJson | null {
  const text = stdout.trim();
  const start = text.indexOf("{");
  if (start < 0) return null;
  try { return JSON.parse(text.slice(start)); } catch { return null; }
}

export function geminiCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  const resume = env.ORCH_RESUME_SESSION && !args.includes("--resume") && !args.includes("-r") ? ["--resume", env.ORCH_RESUME_SESSION] : [];
  const approval = args.some((a) => a === "--approval-mode" || a.startsWith("--approval-mode=") || a === "-y" || a === "--yolo") ? [] : ["--approval-mode", "yolo"];
  return {
    binary: "gemini",
    argv: ["-p", prompt, "--output-format", "json", ...approval, ...resume, ...args],
    env,
    capture: true,
    transformOutput: (stdout) => { const r = geminiResponse(stdout); return r === null ? stdout : (r.response ?? ""); },
    errorOnOutput: (stdout) => { const e = geminiResponse(stdout)?.error; return e !== undefined && e !== null; },
  };
}
