import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

/**
 * DeepSeek Harness `dsh` (github.com/deepseek-ai/deepseek-harness: README, docs/cli-help.md "dsh headless",
 * packages/bundle/headless/README.md, read 2026-12-15).
 * Headless: `dsh --profile headless --json <task>` writes newline-delimited events, opening with a `session` event
 * (`sessionId`) and ending with `final` (`sessionId`, `reason`, the answer). Exit 0 = turn ended, 1 = aborted or errored.
 * Resume: `--session-id <id>`. There is no `--model` flag: the model comes from the profile settings.
 * Hub route: the direct DeepSeek route reads `DEEPSEEK_BASE_URL` and `DEEPSEEK_API_KEY` from the launch environment
 * (docs/development.md and the Python SDK guide), so the hub's `/v1` URL and key go there.
 * The headless profile edits files only with a permission preset: add `--permission-mode workspace-write --approval-policy never` to the profile flags in a sandbox.
 */
interface DshEvent { type?: string; sessionId?: string; session?: { sessionId?: string }; text?: string; message?: string; reason?: string | null; answer?: string; response?: string; content?: string }

function events(stdout: string): DshEvent[] {
  const list: DshEvent[] = [];
  for (const line of stdout.split("\n")) {
    try { const e = JSON.parse(line); if (e && typeof e === "object") list.push(e); } catch {}
  }
  return list;
}

export function dshFinal(stdout: string): DshEvent | null {
  return events(stdout).reverse().find((e) => e.type === "final") ?? null;
}

export function dshSessionId(stdout: string): string | null {
  for (const e of events(stdout)) {
    const id = e.type === "session" ? (e.sessionId ?? e.session?.sessionId) : undefined;
    if (typeof id === "string" && id !== "") return id;
  }
  return dshFinal(stdout)?.sessionId ?? null;
}

/** The answer of the `final` event. The documented fields are `sessionId` and `reason` plus the answer text; accept the common names. */
export function dshAnswer(stdout: string): string | null {
  const f = dshFinal(stdout);
  if (f === null) return null;
  return f.answer ?? f.text ?? f.response ?? f.content ?? f.message ?? "";
}

export function dshCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  if (env.LLM_HUB_V1_URL && !env.DEEPSEEK_BASE_URL) {
    env.DEEPSEEK_BASE_URL = env.LLM_HUB_V1_URL;
    env.DEEPSEEK_API_KEY ||= env.LLM_HUB_KEY || "llm-hub";
  }
  const resume = env.ORCH_RESUME_SESSION && !args.includes("--session-id") ? ["--session-id", env.ORCH_RESUME_SESSION] : [];
  return {
    binary: "dsh",
    argv: ["--profile", "headless", "--json", ...resume, ...args, prompt],
    env,
    capture: true,
    transformOutput: (stdout) => dshAnswer(stdout) ?? stdout,
    // a failed turn still ends with `final`: the exit code carries it; an `error` event without `final` also fails
    errorOnOutput: (stdout) => dshFinal(stdout) === null && events(stdout).some((e) => e.type === "error"),
  };
}
