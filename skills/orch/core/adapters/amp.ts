import type { Env } from "./spawn.ts";
import type { AdapterCommand } from "./codex.ts";

/**
 * Amp CLI (ampcode.com/docs/cli/execute-mode and /docs/cli/streaming-json, read 2026-12-15).
 * Headless: `amp -x <prompt> --stream-json`. Exit 0 = turn finished, 1 = failed, a tool call that needs approval,
 * or SIGINT/SIGTERM. A non-interactive run needs `AMP_API_KEY` (an `sgamp_` access token) or a saved `amp login`.
 * Resume: `amp threads continue <thread-id> -x <prompt>`; the thread id is the `session_id` of the stream (`T-...`).
 * Amp has no custom model endpoint: it always talks to the Amp server, so there is no llm-hub route and no `--model`.
 * Tool calls that need approval fail the run: add `--dangerously-allow-all` to the profile flags inside a sandbox only.
 */
interface AmpResult { type?: string; subtype?: string; is_error?: boolean; result?: string; session_id?: string }

/** The last `result` message of a `--stream-json` run, or null. */
export function ampResult(stdout: string): AmpResult | null {
  let found: AmpResult | null = null;
  for (const line of stdout.split("\n")) {
    try {
      const event = JSON.parse(line);
      if (event?.type === "result") found = event;
    } catch {}
  }
  return found;
}

/** The thread id (`T-...`) from the stream's `init` or `result` message. */
export function ampThreadId(stdout: string): string | null {
  let id: string | null = null;
  for (const line of stdout.split("\n")) {
    try {
      const event = JSON.parse(line);
      if (typeof event?.session_id === "string" && event.session_id !== "") id = event.session_id;
    } catch {}
  }
  return id;
}

export function ampCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  const resume = env.ORCH_RESUME_SESSION ? ["threads", "continue", env.ORCH_RESUME_SESSION] : [];
  return {
    binary: "amp",
    argv: [...resume, "-x", prompt, "--stream-json", ...args],
    env,
    capture: true,
    transformOutput: (stdout) => {
      const r = ampResult(stdout);
      return r === null ? stdout : (r.result ?? "");
    },
    errorOnOutput: (stdout) => ampResult(stdout)?.is_error === true,
  };
}
