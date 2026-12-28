import { type ChatPart, parseParts } from "../../shared/chat-parts";
import type { Message } from "../lib/chat-types";

export interface PauseEvent { message: Message; name: string; schedule: string }
export type ThreadItem = { kind: "message"; message: Message } | { kind: "tools"; id: string; messages: Message[] }
  | { kind: "pauses"; id: string; events: PauseEvent[] };

export const partsOf = (m: Message): ChatPart[] | null => parseParts(m.parts);

const isCall = (m: Message): boolean => m.role === "tool" && (partsOf(m)?.some((p) => p.type === "tool-call") ?? false);

function pauseEvent(message: Message): PauseEvent | null {
  if (message.role !== "assistant" || message.status !== "error" || message.attachments.length) return null;
  const parts = partsOf(message);
  const part = parts?.find(p => p.type === "automation");
  const prefix = "Schedule paused: ";
  if (part?.kind !== "schedule" || part.level !== "error" || !part.item_id || part.link || part.counter || !part.title.startsWith(prefix)) return null;
  if (parts?.some(p => p !== part && (p.type !== "text" || p.text !== message.content))) return null;
  return { message, name: part.title.slice(prefix.length), schedule: part.item_id };
}

/** Only neighbours in display order can share a row. */
export function groupThread(messages: readonly Message[], previous: readonly ThreadItem[] = []): ThreadItem[] {
  const keys = new Set(previous.filter(item => item.kind === "pauses").map(item => item.id));
  const out: ThreadItem[] = [];
  for (const message of messages) {
    const last = out[out.length - 1];
    const pause = pauseEvent(message);
    if (pause !== null) {
      if (last?.kind === "pauses" && last.events[0]?.schedule === pause.schedule) {
        last.events.push(pause);
        if (keys.has(message.id)) last.id = message.id;
      } else {
        out.push({ kind: "pauses", id: message.id, events: [pause] });
      }
    } else if (isCall(message)) {
      if (last?.kind === "tools") {
        last.messages.push(message);
      } else {
        out.push({ kind: "tools", id: message.id, messages: [message] });
      }
    } else {
      out.push({ kind: "message", message });
    }
  }
  return out;
}
