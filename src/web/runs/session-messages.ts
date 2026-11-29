import type { ChatPart } from "../../shared/chat-parts";
import type { SessionChatMessage } from "../../shared/types/chat-envelope";
import type { Message } from "../lib/chat-types";
import type { ActivityEnvelope, ActivityMessage } from "../lib/owner-activity";

function partsOf(message: ActivityMessage): ChatPart[] {
  return message.parts.map((part, index): ChatPart => {
    if (part.kind === "text") {
      return { type: "text", text: part.text };
    }
    if (part.kind === "reasoning") {
      return { type: "reasoning", text: part.text };
    }
    return {
      type: "tool-call",
      id: part.id ?? `${message.id}:tool:${index}`,
      name: part.tool ?? "tool",
      summary: part.text,
      input: part.input,
      state: part.state ?? "done",
      ...(part.output === undefined ? {} : { output: part.output }),
      ...(part.started_at === undefined ? {} : { started_at: part.started_at }),
      ...(part.ended_at === undefined ? {} : { ended_at: part.ended_at }),
    };
  });
}

export function sessionMessagesFromParts(messages: SessionChatMessage[], chatId: string): Message[] {
  return messages.flatMap((source): Message[] => {
    const content = source.parts.filter((part) => part.type === "text").map((part) => part.text).join("\n\n");
    const base = {
      id: source.id,
      chat_id: chatId,
      status: "done" as const,
      error: null,
      model_used: null,
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: null,
      started_at: source.timestamp,
      finished_at: source.timestamp,
      created_at: source.timestamp ?? "",
      attachments: [],
    };
    const calls = source.parts.filter((part) => part.type === "tool-call");
    const nonCalls = source.parts.filter((part) => part.type !== "tool-call");
    const rows: Message[] = [];
    if (content !== "" || nonCalls.length > 0) {
      rows.push({ ...base, role: source.role, content, parts: nonCalls });
    }
    calls.forEach((call, index) => rows.push({ ...base, id: `${source.id}:tool:${index}`, role: "tool", content: "", parts: [call] }));
    return rows;
  });
}

export function sessionMessages(body: ActivityEnvelope, chatId: string): Message[] {
  return body.messages.flatMap((source): Message[] => {
    const content = source.parts.filter((part) => part.kind === "text").map((part) => part.text).join("\n\n");
    const base = {
      id: source.id,
      chat_id: chatId,
      status: "done" as const,
      error: null,
      model_used: null,
      input_tokens: 0,
      output_tokens: 0,
      cost_usd: null,
      started_at: source.time,
      finished_at: source.time,
      created_at: source.time ?? "",
      attachments: [],
    };
    const parts = partsOf(source);
    const role: Message["role"] = source.role === "user" ? "user" : source.role === "assistant" ? "assistant" : "tool";
    if (role === "assistant" && parts.some((part) => part.type === "tool-call")) {
      const nonToolParts = parts.filter((part) => part.type !== "tool-call");
      const calls = parts.filter((part) => part.type === "tool-call");
      const rows: Message[] = [];
      if (content !== "" || nonToolParts.length > 0) {
        rows.push({ ...base, role: "assistant", content, parts: nonToolParts });
      }
      calls.forEach((call, index) => {
        rows.push({ ...base, id: `${source.id}:tool:${index}`, role: "tool", content: "", parts: [call] });
      });
      return rows;
    }
    return [{ ...base, role, content, parts }];
  });
}
