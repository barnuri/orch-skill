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

type RowBase = Omit<Message, "role" | "content" | "parts">;

/**
 * One source message to chat rows in part order, the way the chat store keeps them: text joins into the
 * message's own row (id = source id), each reasoning part and each tool call gets its own "tool" row,
 * because MessageView renders reasoning and tool cards only on tool rows.
 */
function rowsOf(base: RowBase, role: Message["role"], parts: ChatPart[]): Message[] {
  const rows: Message[] = [];
  const texts: string[] = [];
  const rest: ChatPart[] = [];
  let main = -1;
  let calls = 0;
  let thoughts = 0;
  for (const part of parts) {
    if (role !== "assistant" || (part.type !== "tool-call" && part.type !== "reasoning")) {
      if (part.type === "text") {
        texts.push(part.text);
      } else {
        rest.push(part);
      }
      if (main === -1) {
        main = rows.length;
        rows.push({ ...base, role, content: "", parts: [] });
      }
    } else if (part.type === "reasoning") {
      rows.push({ ...base, id: `${base.id}:reasoning:${thoughts++}`, role: "tool", content: "", parts: [part] });
    } else {
      rows.push({ ...base, id: `${base.id}:tool:${calls++}`, role: "tool", content: "", parts: [part] });
    }
  }
  if (main !== -1) {
    rows[main] = { ...base, role, content: texts.join("\n\n"), parts: rest };
  }
  return rows;
}

const baseOf = (id: string, chatId: string, time: string | null): RowBase => ({
  id,
  chat_id: chatId,
  status: "done",
  error: null,
  model_used: null,
  input_tokens: 0,
  output_tokens: 0,
  cost_usd: null,
  started_at: time,
  finished_at: time,
  created_at: time ?? "",
  attachments: [],
});

export function sessionMessagesFromParts(messages: SessionChatMessage[], chatId: string): Message[] {
  return messages.flatMap((source): Message[] => rowsOf(baseOf(source.id, chatId, source.timestamp), source.role, source.parts));
}

const TOOL_LINE = /^(?:[$>]|tool|run|command)\s+(.+)$/i;

function logToolPart(line: string, index: number): ChatPart | null {
  const match = TOOL_LINE.exec(line);
  if (match === null) {
    return null;
  }
  const command = match[1]?.trim() ?? "";
  return command === "" ? null : { type: "tool-call", id: `log-tool-${index}`, name: "command", summary: command, input: { command }, state: "done" };
}

export function sessionMessagesFromLog(text: string, chatId: string): Message[] {
  const lines = text.split("\n").map((line) => line.replaceAll(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").trimEnd());
  const parts: ChatPart[] = [];
  const output: string[] = [];
  const rows: Message[] = [];
  const flush = (): void => {
    const content = output.join("\n").trim();
    if (content !== "") {
      rows.push(...rowsOf(baseOf(`log-${rows.length}`, chatId, null), "assistant", [{ type: "text", text: content }]));
    }
    output.length = 0;
  };
  for (const line of lines) {
    const tool = logToolPart(line, parts.length);
    if (tool === null) {
      output.push(line);
      continue;
    }
    flush();
    parts.push(tool);
    rows.push(...rowsOf(baseOf(`log-tool-${parts.length}`, chatId, null), "assistant", [tool]));
  }
  flush();
  return rows;
}

export function sessionMessages(body: ActivityEnvelope, chatId: string): Message[] {
  // "idle" and other marker rows carry no parts: nothing to show.
  return body.messages.filter((source) => source.parts.length > 0).flatMap((source): Message[] => {
    // opencode "synthetic" messages (background results, injected notes) are input to the model.
    const role: Message["role"] = source.role === "user" || source.role === "synthetic" ? "user" : source.role === "assistant" ? "assistant" : "tool";
    return rowsOf(baseOf(source.id, chatId, source.time), role, partsOf(source));
  });
}
