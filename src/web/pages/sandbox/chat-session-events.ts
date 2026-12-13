import type { SandboxChatRow } from "../../../shared/dto/sandbox-chat";
import type { Message } from "../../lib/chat-types";

export type SessionEvent =
  | { readonly kind: "row"; readonly row: SandboxChatRow }
  | { readonly kind: "delta"; readonly id: string; readonly text: string }
  | { readonly kind: "done" }
  | { readonly kind: "error"; readonly code: string; readonly message: string };

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function toEvent(name: string, data: string): SessionEvent | null {
  let payload: Record<string, unknown>;
  try {
    payload = record(JSON.parse(data));
  } catch {
    return null;
  }
  const kind = name === "message" && typeof payload.type === "string" ? payload.type : name;
  if (kind === "row") {
    const row = record(payload.row);
    return typeof row.id === "string" ? { kind: "row", row: row as unknown as SandboxChatRow } : null;
  }
  if (kind === "delta") {
    return typeof payload.id === "string" && typeof payload.text === "string" ? { kind: "delta", id: payload.id, text: payload.text } : null;
  }
  if (kind === "done") return { kind: "done" };
  if (kind === "error") {
    return { kind: "error", code: typeof payload.code === "string" ? payload.code : "error", message: typeof payload.message === "string" ? payload.message : "The chat failed." };
  }
  return null;
}

/** Splits a Server-Sent Events buffer into session events and the unfinished rest. Unknown events are dropped. */
export function parseSessionEvents(buffer: string): { readonly events: SessionEvent[]; readonly rest: string } {
  const blocks = buffer.replace(/\r\n/g, "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: SessionEvent[] = [];
  for (const block of blocks) {
    let name = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) name = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length === 0) continue;
    const event = toEvent(name, data.join("\n"));
    if (event !== null) events.push(event);
  }
  return { events, rest };
}

/** The rows with one event applied. `row` upserts by id (new ids append); `delta` appends to a row's text. */
export function applyEvent(rows: readonly SandboxChatRow[], event: SessionEvent): readonly SandboxChatRow[] {
  if (event.kind === "row") {
    const at = rows.findIndex((row) => row.id === event.row.id);
    if (at < 0) return [...rows, event.row];
    return rows.map((row, index) => (index === at ? event.row : row));
  }
  if (event.kind === "delta") {
    if (!rows.some((row) => row.id === event.id)) return rows;
    return rows.map((row) => (row.id === event.id ? appendText(row, event.text) : row));
  }
  return rows;
}

function appendText(row: SandboxChatRow, text: string): SandboxChatRow {
  const parts = row.parts;
  if (parts === null || parts === undefined) return { ...row, content: row.content + text };
  const last = parts.map((part) => record(part).type).lastIndexOf("text");
  if (last < 0) return { ...row, content: row.content + text };
  return {
    ...row,
    content: row.content + text,
    parts: parts.map((part, index) => (index === last ? { ...record(part), text: String(record(part).text ?? "") + text } : part)),
  };
}

/** Ends every row that still streams, used when a stream ends or breaks so no spinner stays on. */
export function settleRows(rows: readonly SandboxChatRow[], status: "done" | "error" | "stopped" = "done"): readonly SandboxChatRow[] {
  return rows.map((row) => (row.status === "streaming" ? { ...row, status } : row));
}

/** A transcript row as the orch chat components expect it. */
export function rowToMessage(row: SandboxChatRow): Message {
  return {
    ...row,
    error: row.error ?? null,
    model_used: row.model_used ?? null,
    input_tokens: row.input_tokens ?? 0,
    output_tokens: row.output_tokens ?? 0,
    cost_usd: row.cost_usd ?? null,
    started_at: row.started_at ?? null,
    finished_at: row.finished_at ?? null,
    parts: (row.parts ?? null) as Message["parts"],
    attachments: [],
  } as Message;
}

export const anyStreaming = (rows: readonly SandboxChatRow[]): boolean => rows.some((row) => row.status === "streaming");
