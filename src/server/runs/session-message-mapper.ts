import { diffFromToolInput, todoItemsFromInput, isTodoTool, summarizeToolInput } from "../../shared/chat-parts";
import type { ChatPart } from "../../shared/chat-parts";
import type { ChatTurn } from "../../shared/types/chat-turn";

export interface SessionMessage {
  id: string;
  role: "user" | "assistant";
  timestamp: string | null;
  parts: ChatPart[];
}

export function resultText(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (!Array.isArray(value)) {
    return value === undefined || value === null ? "" : JSON.stringify(value);
  }
  return value.map((entry) => {
    if (typeof entry === "string") {
      return entry;
    }
    if (typeof entry === "object" && entry !== null) {
      const record = entry as Record<string, unknown>;
      return typeof record.text === "string" ? record.text : JSON.stringify(entry);
    }
    return String(entry);
  }).join("\n");
}

export function toolParts(id: string, name: string, input: unknown, output: string | undefined, timestamp: string | null): ChatPart[] {
  const call: Extract<ChatPart, { type: "tool-call" }> = {
    type: "tool-call",
    id,
    name,
    summary: summarizeToolInput(input),
    input,
    state: output === undefined ? "running" : "done",
    ...(output === undefined ? {} : { output }),
    ...(timestamp === null ? {} : { started_at: timestamp }),
  };
  const extra: ChatPart[] = [call];
  if (isTodoTool(name)) {
    const todos = todoItemsFromInput(input);
    if (todos !== null) {
      extra.push({ type: "todo", items: todos });
    }
  }
  const diff = diffFromToolInput(name, input);
  if (diff !== null) {
    extra.push(diff);
  }
  return extra;
}

export function legacyTurn(message: SessionMessage): ChatTurn {
  const text = message.parts.filter((part): part is Extract<ChatPart, { type: "text" }> => part.type === "text").map((part) => part.text).join("\n\n");
  const tools = message.parts.filter((part): part is Extract<ChatPart, { type: "tool-call" }> => part.type === "tool-call").map((part) => ({ name: part.name, summary: part.summary }));
  return { id: message.id, role: message.role, timestamp: message.timestamp, text, tools };
}
