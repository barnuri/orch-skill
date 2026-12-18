import { test, expect } from "bun:test";
import { join } from "node:path";
import { orch, seedHome, readJson, autoCleanup } from "../helpers";
autoCleanup();

test("schedule add --kind reminder, ack snooze and fired", () => {
  const home = seedHome();
  const o = orch(home);
  const at = Math.floor(Date.now() / 1000) + 3600;
  const r = o("schedule", "add", "--kind", "reminder", "--name", "r", "--at", String(at), "--message", "hi", "--channel", "slack");
  expect(r.rc).toBe(0);
  const id = r.out.trim();
  const file = join(home, "schedules", id, "schedule.json");
  const s = readJson(file);
  expect(s.kind).toBe("reminder");
  expect(s.next_at).toBe(at);
  expect(s.payload).toEqual({ type: "message", text: "hi" });
  expect(s.channels).toEqual(["slack"]);
  expect(o("schedule", "ack", id, "--snooze", "bogus").rc).toBe(2);
  expect(o("schedule", "fired", id, "--at", String(at)).rc).toBe(0);
  const f = readJson(file);
  expect(f.enabled).toBe(false);
  expect(f.next_at).toBeNull();
  expect(f.runs[0].kind).toBe("reminder");
  expect(o("schedule", "tick").rc).toBe(0);
});

test("a past or conflicting reminder is refused", () => {
  const o = orch(seedHome());
  expect(o("schedule", "add", "--kind", "reminder", "--name", "r", "--at", "1000", "--message", "x").rc).toBe(2);
  expect(o("schedule", "add", "--kind", "reminder", "--name", "r", "--every", "1h", "--cron", "* * * * *", "--message", "x").rc).toBe(2);
});

test("remind parses the phrase and writes a reminder", () => {
  const home = seedHome();
  const o = orch(home);
  const r = o("remind", "tomorrow 9am", "call mom", "--json");
  expect(r.rc).toBe(0);
  const j = JSON.parse(r.out.trim().split("\n").pop()!);
  const s = readJson(join(home, "schedules", j.id, "schedule.json"));
  expect(s.trigger.type).toBe("at");
  expect(s.timezone).toBe("Asia/Jerusalem");
  expect(o("remind", "soonish", "x").rc).toBe(2);
  expect(o("remind", "every 7 days", "repost", "--prompt", "--chat", "chat-1").rc).toBe(0);
});

test("fired does not overwrite a snooze that won the race", () => {
  const home = seedHome();
  const o = orch(home);
  const at = Math.floor(Date.now() / 1000) + 3600;
  const id = o("schedule", "add", "--kind", "reminder", "--name", "r", "--at", String(at), "--message", "hi").out.trim();
  const file = join(home, "schedules", id, "schedule.json");
  expect(o("schedule", "ack", id, "--snooze", "10m").rc).toBe(0);
  const snoozedTo = readJson(file).next_at;
  expect(o("schedule", "fired", id, "--at", String(at)).rc).toBe(0);
  const f = readJson(file);
  expect(f.enabled).toBe(true);
  expect(f.next_at).toBe(snoozedTo);
  expect(f.runs[0].kind).toBe("reminder");
});
