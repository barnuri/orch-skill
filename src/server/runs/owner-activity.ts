import { resolve } from "node:path";

import { isRunId } from "./run-id";

const DISPATCH: string = resolve(import.meta.dir, "../../../skills/orch/scripts/dispatch.ts");
export const ACTIVITY_MESSAGES = 20;
export const ACTIVITY_MAX_BYTES = 8192;
export const ACTIVITY_CACHE_MS = 5_000;
export const ACTIVITY_TIMEOUT_MS = 3_500;
/** Messages per older-history page (`?before=<seq>`), and the byte cap of one such page. */
export const ACTIVITY_OLDER_PAGE = 30;
export const ACTIVITY_OLDER_MAX_BYTES = 256 * 1024;
const MAX_PARTS = 1000;

export interface ActivityPart {
  kind: "text" | "tool" | "reasoning";
  text: string;
  tool?: string;
  id?: string;
  input?: unknown;
  output?: string;
  state?: "running" | "done" | "error";
  started_at?: string;
  ended_at?: string;
}

export interface ActivityMessage {
  id: string;
  role: string;
  time: string | null;
  parts: ActivityPart[];
  /** opencode session_message seq: the paging cursor. */
  seq?: number;
}

export interface ActivityBody {
  state: "ok" | "gone" | "unknown";
  messages: ActivityMessage[];
  next: string | null;
  /** Cursor for `before`: the seq of the oldest returned message when older history exists; null at the session start. */
  older?: string | null;
  /** Context tokens of the newest assistant message (input + cache read); null when not reported. */
  context_tokens?: number | null;
}

export type ActivityResult = { kind: "none" } | { kind: "ok"; body: ActivityBody };
export interface SpawnPage { limit: number; before?: number }
export type RawSpawner = (runId: string, nodeId: string, timeoutMs: number, page?: SpawnPage) => Promise<{ code: number; stdout: string }>;

function clip(value: unknown, max: number): string {
  const text = typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value);
  return text.replace(/\s+/g, " ").trim().slice(0, max);
}

/** Raw text for chat rendering: newlines, indentation and Markdown kept, no cap. */
function rawText(value: unknown): string {
  return typeof value === "string" ? value : value === undefined || value === null ? "" : JSON.stringify(value);
}

function iso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value < 1e12 ? value * 1000 : value).toISOString();
  }
  return typeof value === "string" && value !== "" ? value : null;
}

function toolLine(input: unknown): string {
  if (input && typeof input === "object") {
    const first = Object.values(input as Record<string, unknown>).find((v) => typeof v === "string" || typeof v === "number");
    return rawText(first ?? input);
  }
  return rawText(input);
}

/** opencode v2 tool output: `state.content` is a list of `{ type: "text", text }` blocks. */
function contentText(value: unknown): string | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const texts = value.filter((b) => b && typeof b === "object" && typeof (b as Record<string, unknown>).text === "string").map((b) => (b as Record<string, unknown>).text as string);
  return texts.length === 0 ? undefined : texts.join("\n");
}

export function reduceMessage(raw: Record<string, unknown>): ActivityMessage {
  const content = (raw.content ?? raw.parts ?? []) as unknown;
  const parts: ActivityPart[] = [];
  for (const p of Array.isArray(content) ? (content as Record<string, unknown>[]) : []) {
    if (parts.length >= MAX_PARTS || !p || typeof p !== "object") {
      continue;
    }
    if (p.type === "text") {
      parts.push({ kind: "text", text: rawText(p.text) });
    } else if (p.type === "reasoning") {
      parts.push({ kind: "reasoning", text: rawText(p.text ?? p.reasoning) });
    } else if (p.type === "tool") {
      const state = (p.state ?? {}) as Record<string, unknown>;
      const status = state.status === "error" || p.status === "error" ? "error" : state.status === "completed" || p.status === "completed" ? "done" : "running";
      const input = p.input ?? state.input;
      const output = state.output ?? p.output ?? contentText(state.content);
      parts.push({
        kind: "tool",
        id: clip(p.id ?? p.callID ?? raw.id, 120),
        tool: clip(p.tool ?? p.name, 60),
        text: toolLine(input),
        input,
        ...(typeof output === "string" ? { output: output } : {}),
        state: status,
        ...(iso(state.started ?? p.started) === null ? {} : { started_at: iso(state.started ?? p.started) as string }),
        ...(iso(state.completed ?? p.completed) === null ? {} : { ended_at: iso(state.completed ?? p.completed) as string }),
      });
    }
  }
  // opencode v2 user and synthetic messages carry their text at the top level, not as a part.
  if (parts.length === 0 && typeof raw.text === "string" && raw.text !== "") {
    parts.push({ kind: "text", text: raw.text });
  }
  const time = (raw.time ?? {}) as Record<string, unknown>;
  return {
    id: clip(raw.id, 80),
    role: clip(raw.role ?? raw.type, 20),
    time: iso(time.created ?? time.completed ?? raw.created),
    parts,
    ...(typeof raw.seq === "number" && Number.isFinite(raw.seq) ? { seq: raw.seq } : {}),
  };
}

/** Input plus cache-read tokens of the newest message that reports tokens (data is newest first). */
function contextTokensOf(data: Record<string, unknown>[]): number | null {
  for (const m of data) {
    const t = m.tokens;
    if (t && typeof t === "object") {
      const o = t as Record<string, unknown>;
      const cache = o.cache && typeof o.cache === "object" ? ((o.cache as Record<string, unknown>).read ?? 0) : 0;
      const total = Number(o.input ?? 0) + Number(cache);
      if (Number.isFinite(total) && total > 0) {
        return total;
      }
    }
  }
  return null;
}

export interface ReduceOptions { limit?: number; maxBytes?: number }

/**
 * Raw opencode answer (newest first) to a bounded, oldest-first summary under `maxBytes`.
 * `older` is the seq of the oldest kept message when anything older exists (more rows than
 * `limit`, or messages dropped by the byte cap), so a client can page back with `before`.
 */
export function reduceActivity(rawJson: string, after: string | null, opts: ReduceOptions = {}): ActivityBody {
  const limit = opts.limit ?? ACTIVITY_MESSAGES;
  const maxBytes = opts.maxBytes ?? ACTIVITY_MAX_BYTES;
  let data: unknown;
  try {
    data = (JSON.parse(rawJson) as { data?: unknown }).data;
  } catch {
    return { state: "unknown", messages: [], next: null };
  }
  if (!Array.isArray(data)) {
    return { state: "unknown", messages: [], next: null };
  }
  const contextTokens = contextTokensOf(data as Record<string, unknown>[]);
  let messages = (data as Record<string, unknown>[]).slice(0, limit).reverse().map(reduceMessage);
  let more = data.length > limit;
  if (after !== null) {
    const at = messages.findIndex((m) => m.id === after);
    messages = at === -1 ? messages : messages.slice(at + 1);
  }
  while (messages.length > 1 && JSON.stringify(messages).length > maxBytes) {
    messages = messages.slice(1);
    more = true;
  }
  const last = messages[messages.length - 1];
  const first = messages[0];
  const older = after === null && more && first?.seq !== undefined ? String(first.seq) : null;
  return { state: "ok", messages, next: last ? last.id : after, older, context_tokens: contextTokens };
}

async function spawnRaw(home: string, runId: string, nodeId: string, timeoutMs: number, page?: SpawnPage): Promise<{ code: number; stdout: string }> {
  const extra = page === undefined ? [] : ["--limit", String(page.limit), ...(page.before === undefined ? [] : ["--before", String(page.before)])];
  const proc = Bun.spawn([process.execPath, DISPATCH, "node", "activity", runId, nodeId, ...extra], {
    env: { ...process.env, HARNESS_ORCH_HOME: home, ORCH_NO_ANNOUNCE: "1", ORCH_OWNER_CALL_TIMEOUT: "3" },
    stdout: "pipe",
    stderr: "ignore",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
  });
  const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { code, stdout };
}

export function homeSpawner(home: string): RawSpawner {
  return (runId, nodeId, timeoutMs, page) => spawnRaw(home, runId, nodeId, timeoutMs, page);
}

/** One opencode call at a time (a promise chain), the raw answer cached 5 s per node. */
export class OwnerActivityReader {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly cache = new Map<string, { at: number; result: { code: number; stdout: string } }>();

  constructor(
    private readonly spawn: RawSpawner,
    private readonly now: () => number = Date.now,
  ) {}

  async read(runId: string, nodeId: string, after: string | null): Promise<ActivityResult> {
    if (!isRunId(runId) || !isRunId(nodeId)) {
      return { kind: "none" };
    }
    const key = `${runId}/${nodeId}`;
    const hit = this.cache.get(key);
    let raw: { code: number; stdout: string };
    if (hit && this.now() - hit.at < ACTIVITY_CACHE_MS) {
      raw = hit.result;
    } else {
      // One row past the window tells whether older history exists.
      raw = await this.queue(runId, nodeId, { limit: ACTIVITY_MESSAGES + 1 });
      this.cache.set(key, { at: this.now(), result: raw });
    }
    return this.result(raw, () => reduceActivity(raw.stdout, after));
  }

  /** One page of history older than message seq `before`, oldest first; not cached (history does not change). */
  async readOlder(runId: string, nodeId: string, before: number): Promise<ActivityResult> {
    if (!isRunId(runId) || !isRunId(nodeId) || !Number.isSafeInteger(before) || before < 0) {
      return { kind: "none" };
    }
    const raw = await this.queue(runId, nodeId, { limit: ACTIVITY_OLDER_PAGE + 1, before });
    return this.result(raw, () => reduceActivity(raw.stdout, null, { limit: ACTIVITY_OLDER_PAGE, maxBytes: ACTIVITY_OLDER_MAX_BYTES }));
  }

  private queue(runId: string, nodeId: string, page: SpawnPage): Promise<{ code: number; stdout: string }> {
    const run = this.chain.then(() => this.spawn(runId, nodeId, ACTIVITY_TIMEOUT_MS, page).catch(() => ({ code: 1, stdout: "" })));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private result(raw: { code: number; stdout: string }, ok: () => ActivityBody): ActivityResult {
    if (raw.code === 4 || raw.code === 2) {
      return { kind: "none" };
    }
    if (raw.code === 3) {
      return { kind: "ok", body: { state: "gone", messages: [], next: null } };
    }
    if (raw.code !== 0) {
      return { kind: "ok", body: { state: "unknown", messages: [], next: null } };
    }
    return { kind: "ok", body: ok() };
  }
}
