import type { ChatPart } from "../chat-parts";
import type { ChatTurn } from "./chat-turn";

export interface SessionChatMessage {
  id: string;
  role: "user" | "assistant";
  timestamp: string | null;
  parts: ChatPart[];
}

export interface ChatEnvelope {
  job_id: string;
  session: string | null;
  turns: ChatTurn[];
  messages: SessionChatMessage[];
  truncated: boolean;
}
