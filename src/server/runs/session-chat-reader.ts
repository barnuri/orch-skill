import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { ChatTurn } from "../../shared/types/chat-turn";
import { mapClaudeLine, newClaudeMapState } from "./claude-session-mapper";
import { legacyTurn, type SessionMessage } from "./session-message-mapper";

export type ChatReadResult =
  | { kind: "ok"; turns: ChatTurn[]; messages: SessionMessage[]; truncated: boolean }
  | { kind: "missing" }
  | { kind: "invalid" };

export class SessionChatReader {
  private static readonly SESSION_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  private static readonly MAX_BYTES = 8 * 1024 * 1024;
  private readonly claudeHome: string;

  constructor(claudeHome: string = SessionChatReader.defaultClaudeHome()) {
    this.claudeHome = claudeHome;
  }

  static defaultClaudeHome(): string {
    const configured = process.env.CLAUDE_CONFIG_DIR;
    return configured !== undefined && configured !== "" ? configured : join(homedir(), ".claude");
  }

  transcriptPath(session: string): string | null {
    if (!SessionChatReader.SESSION_ID.test(session)) {
      return null;
    }
    let projects: string[];
    try {
      projects = readdirSync(join(this.claudeHome, "projects"));
    } catch (error) {
      if (error instanceof Error) {
        return null;
      }
      throw error;
    }
    for (const project of projects) {
      const path = join(this.claudeHome, "projects", project, `${session}.jsonl`);
      if (existsSync(path)) {
        return path;
      }
    }
    return null;
  }

  read(session: string): ChatReadResult {
    if (!SessionChatReader.SESSION_ID.test(session)) {
      return { kind: "invalid" };
    }
    const path = this.transcriptPath(session);
    if (path === null) {
      return { kind: "missing" };
    }
    let text: string;
    let bytes: number;
    try {
      bytes = statSync(path).size;
      text = readFileSync(path, "utf8");
    } catch (error) {
      if (error instanceof Error) {
        return { kind: "missing" };
      }
      throw error;
    }
    const truncated = bytes > SessionChatReader.MAX_BYTES;
    const lines = (truncated ? text.slice(-SessionChatReader.MAX_BYTES) : text).split("\n");
    const state = newClaudeMapState();
    for (const line of truncated ? lines.slice(1) : lines) {
      if (line.trim() === "") {
        continue;
      }
      try {
        const message = mapClaudeLine(JSON.parse(line) as Parameters<typeof mapClaudeLine>[0], state);
        if (message !== null) {
          state.messages.push(message);
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          throw error;
        }
      }
    }
    return { kind: "ok", messages: state.messages, turns: state.messages.map(legacyTurn), truncated };
  }
}
