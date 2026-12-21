import { join } from "node:path";
import { paths } from "../state/home.ts";
import { freehandSessionId } from "./freehand.ts";

const legacyUuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function freehandSession(value: unknown): string {
  if (typeof value !== "string") { return ""; }
  const session = value.trim();
  const id = freehandSessionId(session);
  if (legacyUuid.test(id) || id.startsWith("ses_") || !/^[a-z\d_][a-z\d_.-]*$/i.test(id)) { return ""; }
  return session;
}

export async function capturedFreehandSession(home: string, node: { job_id?: unknown; session?: unknown }): Promise<string> {
  if (node.job_id) {
    const file = Bun.file(join(paths.jobs(home), String(node.job_id), "session"));
    const captured = freehandSession(await file.text().catch(() => ""));
    if (captured) { return captured; }
  }
  return freehandSession(node.session);
}

export function explicitFreehandResume(args: string[]): boolean {
  return args.some((arg) => arg === "--resume" || arg.startsWith("--resume=") || arg === "-c" || arg === "--continue");
}

/** A configuration or session selection error cannot be repaired by repeating the same invocation. */
export async function freehandRetryBlock(home: string, job: unknown): Promise<string> {
  if (!job) return "";
  const code = (await Bun.file(join(paths.jobs(home), String(job), "freehand_error")).text().catch(() => "")).trim();
  return ["empty_task", "session_not_found", "session_not_unique", "invalid_settings", "credentials",
    "authentication", "invalid_request"].includes(code) ? code : "";
}

function eventSession(line: string): string {
  let event: { type?: string; path?: unknown; id?: unknown; session?: unknown } | null;
  try { event = JSON.parse(line); } catch { return ""; }
  if (event?.type === "session") { return freehandSession(event.path) || freehandSession(event.id); }
  return event?.type === "result" ? freehandSession(event.session) : "";
}

export function captureFreehandSession(save: (session: string) => void): (chunk: string) => void {
  let buffer = "";
  let last = "";
  return (chunk) => {
    const lines = (buffer + chunk).split("\n");
    buffer = chunk === "" ? "" : lines.pop() ?? "";
    for (const line of lines) {
      const session = eventSession(line);
      if (!session || session === last) { continue; }
      save(session);
      last = session;
    }
  };
}
