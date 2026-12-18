import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Schedule } from "../../shared/types/schedule";
import { writeChannels } from "./channels/store";
import { deliverReminder, entryId } from "./deliver";
import { listEntries, readEntry } from "./inbox-store";
import { verifyToken } from "./tokens";

const sched = (over: Partial<Schedule> = {}): Schedule => ({
  id: "sch-1", name: "Pay rent", cron: "", kind: "reminder", enabled: true, created_at: "x", prompt: null, profile: null, command: null, workdir: null, timeout: 0,
  next_at: null, last_run_at: null, last_status: null, runs: [], payload: { type: "message", text: "pay the rent" }, channels: [], ...over,
});
const home = () => mkdtempSync(join(tmpdir(), "rem-"));

test("inbox always receives; push gets actions; token is stored hashed", async () => {
  const h = home();
  const pushed: any[] = [];
  const { entry, token } = await deliverReminder(h, sched({ payload: { type: "prompt", prompt: "repost", run_in: "new" } }), 100, { notify: (c, i) => { pushed.push([c, i]); } });
  expect(entry.id).toBe(entryId("sch-1", 100));
  expect(listEntries(h)).toHaveLength(1);
  expect(readFileSync(join(h, "reminders", "inbox", `${entry.id}.json`), "utf8")).not.toContain(token);
  expect(verifyToken(readEntry(h, entry.id)!, token)).toBe(true);
  expect(pushed[0][0]).toBe("reminder");
  expect(pushed[0][1].actions.map((a: any) => a.action)).toEqual(["done", "snooze", "do"]);
});

test("attached chat gets the message; a gone chat falls back to the inbox with a note", async () => {
  const h = home();
  const posts: string[] = [];
  const s = sched({ target: { kind: "chat", chat_id: "c1", mode: "message" } });
  await deliverReminder(h, s, 1, { chatExists: () => true, postToChat: (_c, t) => posts.push(t) });
  expect(posts).toEqual(["Reminder: pay the rent"]);
  const gone = await deliverReminder(h, s, 2, { chatExists: () => false, postToChat: (_c, t) => posts.push(t) });
  expect(posts).toHaveLength(1);
  expect(gone.entry.note).toBe("chat gone");
  expect(readEntry(h, gone.entry.id)!.state).toBe("open");
});

test("slack failure is noted and does not stop the inbox", async () => {
  const h = home();
  writeChannels(h, { base_url: "http://lan:6724", slack: { webhook_url: "https://hooks.example.com/zzz" } });
  const bodies: string[] = [];
  const { entry } = await deliverReminder(h, sched({ channels: ["slack"] }), 5, { fetcher: async (_u, i) => { bodies.push(i.body); return { ok: false, status: 500 }; } });
  expect(bodies[0]).toContain("/api/reminders/inbox/");
  expect(readEntry(h, entry.id)!.note).toBe("slack answered 500");
});
