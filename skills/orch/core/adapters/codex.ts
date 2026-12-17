import type { Env } from "./spawn.ts";

export interface AdapterCommand {
  binary: string;
  argv: string[];
  env: Env;
  capture?: boolean;
  transformOutput?: (stdout: string) => string;
  /** The job's usage.json (claude adapter shape) from the captured stdout; null writes nothing. Errors never fail the run. */
  usage?: (stdout: string) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null;
  /** Called with each stdout chunk while the process runs; returned lines go to stderr (the node log) at once. */
  liveLines?: (chunk: string) => string[];
  errorOnOutput?: (stdout: string) => boolean;
}

export const CODEX_EFFORTS = ["low", "medium", "high", "max"] as const;

export function codexSessionId(stdout: string): string | null {
  for (const line of stdout.split("\n")) {
    try {
      const event = JSON.parse(line);
      const id = event?.thread_id ?? event?.threadId ?? event?.session_id;
      if (typeof id === "string" && id !== "") return id;
    } catch {}
  }
  return null;
}

/** Parse Codex `--json` lines without leaking protocol records to chat output. */
export function codexResponse(stdout: string): string {
  const text: string[] = [];
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const event = JSON.parse(line);
      if (event?.type === "agent_message" && typeof event?.text === "string") text.push(event.text);
      else if (event?.type === "item.completed" && event?.item?.type === "agent_message" && typeof event?.item?.text === "string") text.push(event.item.text);
      else if (event?.type === "response_item" && event?.item?.type === "message") {
        for (const part of event.item.content ?? []) {
          if (part?.type === "output_text" && typeof part.text === "string") text.push(part.text);
        }
      }
    } catch {
      // Older Codex builds can mix a progress line into JSONL. Keep the final answer only.
    }
  }
  return text.join("");
}

export function codexCommand(prompt: string, args: string[], env: Env): AdapterCommand {
  const effort = env.ORCH_CHAT_EFFORT;
  const resume = env.ORCH_RESUME_SESSION;
  const head = resume ? ["exec", "resume", resume, prompt, "--json"] : ["exec", prompt, "--json"];
  const effortArgs = effort && (CODEX_EFFORTS as readonly string[]).includes(effort) ? ["-c", `model_reasoning_effort="${effort}"`] : [];
  return { binary: "codex", argv: [...head, ...effortArgs, ...args], env, capture: true, transformOutput: codexResponse };
}
