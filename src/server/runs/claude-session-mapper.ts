import type { ChatPart } from "../../shared/chat-parts";
import { resultText, toolParts, type SessionMessage } from "./session-message-mapper";

interface TranscriptLine {
  uuid?: unknown;
  type?: unknown;
  timestamp?: unknown;
  message?: { role?: unknown; content?: unknown };
}

export interface ClaudeMapState {
  messages: SessionMessage[];
  tools: Map<string, { call: Extract<ChatPart, { type: "tool-call" }> }>;
}

export function newClaudeMapState(): ClaudeMapState {
  return { messages: [], tools: new Map() };
}

export function mapClaudeLine(line: TranscriptLine, state: ClaudeMapState): SessionMessage | null {
  const role = line.type === "assistant" ? "assistant" : line.type === "user" ? "user" : null;
  if (role === null) {
    return null;
  }
  const id = typeof line.uuid === "string" ? line.uuid : `claude:${state.messages.length}`;
  const timestamp = typeof line.timestamp === "string" ? line.timestamp : null;
  const content = line.message?.content;
  if (typeof content === "string") {
    const message: SessionMessage = { id, role, timestamp, parts: content === "" ? [] : [{ type: "text", text: content }] };
    return message.parts.length === 0 ? null : message;
  }
  if (!Array.isArray(content)) {
    return null;
  }
  const parts: ChatPart[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) {
      continue;
    }
    const record = block as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      parts.push({ type: "text", text: record.text });
    } else if (record.type === "thinking" && typeof record.thinking === "string") {
      parts.push({ type: "reasoning", text: record.thinking });
    } else if (record.type === "tool_use" && typeof record.name === "string") {
      const toolId = typeof record.id === "string" ? record.id : `${id}:tool:${parts.length}`;
      const tool = toolParts(toolId, record.name, record.input, undefined, timestamp);
      const call = tool.find((part): part is Extract<ChatPart, { type: "tool-call" }> => part.type === "tool-call");
      if (call !== undefined) {
        state.tools.set(toolId, { call });
      }
      parts.push(...tool);
    } else if (record.type === "tool_result" && typeof record.tool_use_id === "string") {
      const tool = state.tools.get(record.tool_use_id);
      if (tool !== undefined) {
        tool.call.state = record.is_error === true || record.is_error === "true" ? "error" : "done";
        tool.call.output = resultText(record.content);
        if (timestamp !== null) {
          tool.call.ended_at = timestamp;
        }
      }
    }
  }
  return parts.length === 0 ? null : { id, role, timestamp, parts };
}
