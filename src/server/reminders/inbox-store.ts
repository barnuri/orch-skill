import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { TokenFields } from "./tokens";

export interface InboxEntry extends TokenFields {
  id: string;
  schedule_id: string;
  fire_at: number;
  created_at: string;
  title: string;
  text: string;
  state: "open" | "done" | "snoozed";
  kind: "message" | "prompt";
  chat_id: string | null;
  /** Why delivery fell back, e.g. "chat gone". */
  note: string | null;
  snoozed_until: number | null;
  ran: boolean;
  /** True once the attached chat has the message (the API process posts it when the ticker could not). */
  chat_posted?: boolean;
}

const dir = (home: string): string => join(home, "reminders", "inbox");

export function writeEntry(home: string, e: InboxEntry): void {
  mkdirSync(dir(home), { recursive: true });
  const file = join(dir(home), `${e.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(e, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

export function readEntry(home: string, id: string): InboxEntry | null {
  if (!/^[A-Za-z0-9@._-]+$/.test(id)) return null;
  try {
    return JSON.parse(readFileSync(join(dir(home), `${id}.json`), "utf8")) as InboxEntry;
  } catch {
    return null;
  }
}

export function listEntries(home: string): InboxEntry[] {
  let names: string[];
  try {
    names = readdirSync(dir(home)).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  const out: InboxEntry[] = [];
  for (const n of names) {
    const e = readEntry(home, n.slice(0, -5));
    if (e !== null) out.push(e);
  }
  return out.sort((a, b) => b.fire_at - a.fire_at || b.id.localeCompare(a.id));
}

export function patchEntry(home: string, id: string, fn: (e: InboxEntry) => void): InboxEntry | null {
  const e = readEntry(home, id);
  if (e === null) return null;
  fn(e);
  writeEntry(home, e);
  return e;
}

/** The entry without its token fields: what the API lists. */
export function publicEntry(e: InboxEntry): Omit<InboxEntry, "token_hash" | "token_expires" | "token_used"> {
  const { token_hash: _h, token_expires: _x, token_used: _u, ...rest } = e;
  return rest;
}
