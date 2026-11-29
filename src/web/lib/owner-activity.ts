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

export interface ActivityEnvelope {
  state: "ok" | "gone" | "unknown";
  messages: ActivityMessage[];
  next: string | null;
  /** Cursor for an older page (`before`); null or absent at the session start. */
  older?: string | null;
  context_tokens?: number | null;
}

export interface ActivityLine {
  key: string;
  time: string | null;
  kind: string;
  text: string;
}

export const AGENT_SESSION_EMPTY = "This node's owner is an agent session. Its activity is read from the session, not from a job log.";
export const INLINE_EMPTY = "Done inline by the orchestrator: no job log. See notes below";

/** Every part becomes one `time  kind  text` line, oldest first. */
export function activityLines(body: ActivityEnvelope): ActivityLine[] {
  const lines: ActivityLine[] = [];
  for (const m of body.messages) {
    m.parts.forEach((p, i) => {
      lines.push({ key: `${m.id}:${i}`, time: m.time, kind: p.kind === "tool" ? `tool ${p.tool ?? ""}`.trim() : p.kind, text: p.text });
    });
  }
  return lines;
}

/** The newest tool or text line, truncated: the card tooltip. */
export function latestActivityLine(body: ActivityEnvelope | undefined | null, max = 100): string | null {
  if (!body) {
    return null;
  }
  const lines = activityLines(body).filter((l) => l.kind !== "reasoning" && l.text !== "");
  const last = lines[lines.length - 1];
  if (!last) {
    return null;
  }
  const text = `${last.kind}: ${last.text.replace(/\s+/g, " ").trim()}`;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Owner is an opencode session and nothing was dispatched: the activity comes from the session. */
export function usesSessionActivity(node: { owner?: string | null; owner_kind?: string | null; job_id: string | null }): boolean {
  const owner = node.owner ?? "";
  const session = node.owner_kind === "session" || /^(agent[\s:]+)?ses_[A-Za-z0-9]+$/.test(owner);
  return session && (node.job_id === null || node.job_id === "");
}

/** No owner (or the coordinator) and no job: the work was done inline. */
export function isInline(node: { owner?: string | null; job_id: string | null; status: string }): boolean {
  const none = (node.owner ?? "") === "" || node.owner === "coordinator";
  return none && (node.job_id === null || node.job_id === "") && node.status !== "waiting";
}

/**
 * Merge a page into the known messages: a known id takes the newer version in place, new ids go
 * before (`older`) or after (`newer`). When every message carries a seq the result is sorted by it.
 */
export function mergeActivity(known: ActivityMessage[], add: ActivityMessage[], side: "older" | "newer"): ActivityMessage[] {
  const byId = new Map(add.map((m) => [m.id, m]));
  const kept = known.map((m) => byId.get(m.id) ?? m);
  const seen = new Set(known.map((m) => m.id));
  const fresh = add.filter((m) => !seen.has(m.id));
  const all = side === "older" ? [...fresh, ...kept] : [...kept, ...fresh];
  return all.every((m) => typeof m.seq === "number") ? all.sort((a, b) => (a.seq as number) - (b.seq as number)) : all;
}
