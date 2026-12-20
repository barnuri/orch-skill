// test-tier: slow (real dispatch.ts processes: schedule, loop and watch engines on a temp home)
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";

import { orchPaths } from "../files/paths";
import { digestToken } from "../http/auth";
import { TempHome } from "../test-support/temp-home";
import type { ServerContext } from "../types/server-context";
import { ChatAutomation, type Notifier, dispatchRunner } from "./automation";
import { ChatService } from "./service";
import type { AgentEvent, AgentSession, SessionFactory } from "./sessions/types";
import { FAKE_LOOP, PROFILES, cleanups, create, installHooks, setup } from "./automation-fixture";

installHooks();


describe("model and migration", () => {
  test("chats carry an unread flag that the automation sets and reading clears", () => {
    const s = setup();
    expect(s.service.store.schemaVersion()).toBeGreaterThanOrEqual(9);
    expect(s.service.store.getChat(s.chat.id)?.unread).toBe(0);
    s.service.postBlock(s.chat.id, { content: "x", part: { type: "automation", kind: "monitor", level: "info", title: "t" } });
    expect(s.service.store.getChat(s.chat.id)?.unread).toBe(1);
    s.service.markRead(s.chat.id);
    expect(s.service.store.getChat(s.chat.id)?.unread).toBe(0);
  });

  test("a chat schedule stores its target, zone and counters", async () => {
    const s = setup();
    const { id } = await create(s, { mode: "fresh", timezone: "Asia/Jerusalem" });
    const row = s.schedule(id);
    expect(row.target).toEqual({ kind: "chat", chat_id: s.chat.id, mode: "fresh" });
    expect(row.timezone).toBe("Asia/Jerusalem");
    expect([row.consecutive_failures, row.retry_at, row.pause_reason]).toEqual([0, null, null]);
    expect(row.next_at).toBeGreaterThan(Date.now() / 1000);
    expect(s.auto.schedulesOf(s.chat.id).map((x) => x.id)).toEqual([id]);
  });
});

describe("CLI", () => {
  test("add --chat and list --chat go through dispatch.ts", async () => {
    const s = setup();
    const add = await s.cli(["schedule", "add", "--chat", s.chat.id, "--mode", "fresh", "--name", "n", "--cron", "0 9 * * 1-5", "--prompt", "p"]);
    expect(add.code).toBe(0);
    const id = add.out.trim();
    const list = await s.cli(["schedule", "list", "--chat", s.chat.id]);
    expect(list.out).toContain(id);
    expect((await s.cli(["schedule", "list", "--chat", "chat-other"])).out.trim()).toBe("no schedules");
    expect((await s.cli(["schedule", "add", "--chat", s.chat.id, "--mode", "weird", "--name", "n", "--cron", "0 9 * * *", "--prompt", "p"])).code).toBe(2);
    expect((await s.cli(["schedule", "add", "--chat", s.chat.id, "--name", "n", "--cron", "0 9 * * *"])).code).toBe(2);
    expect((await s.cli(["schedule", "add", "--chat", s.chat.id, "--tz", "Mars/Base", "--name", "n", "--cron", "0 9 * * *", "--prompt", "p"])).code).toBe(2);
  });
});

describe("schedule validation and limits", () => {
  test("a cron that fires more often than every 5 minutes, or never, is refused", async () => {
    const s = setup();
    await expect(create(s, { cron: "* * * * *" })).rejects.toThrow(/at least 5 minutes/);
    await expect(create(s, { cron: "*/5 * * * *" })).resolves.toBeDefined();
    await expect(create(s, { cron: "61 * * * *" })).rejects.toThrow(/bad or never-matching/);
  });

  test("50 active chat schedules is the limit", async () => {
    const s = setup();
    for (let i = 0; i < 50; i++) {
      const id = `sch-20260101-000000-${i.toString(16).padStart(4, "0")}`;
      mkdirSync(join(s.home.path, "schedules", id), { recursive: true });
      writeFileSync(join(s.home.path, "schedules", id, "schedule.json"), JSON.stringify({ id, enabled: true, target: { kind: "chat", chat_id: "chat-x", mode: "message" }, runs: [], created_at: "2026-01-01T00:00:00Z" }));
    }
    await expect(create(s)).rejects.toThrow(/limit 50/);
  });

  test("an archived chat takes no new schedule", async () => {
    const s = setup();
    s.service.store.setChatArchived(s.chat.id, true);
    await expect(create(s)).rejects.toThrow(/archived/);
  });

  test("edit changes the schedule and pause then resume switch it", async () => {
    const s = setup();
    const { id } = await create(s);
    await s.auto.editSchedule(s.chat.id, id, { name: "Evening", cron: "0 18 * * *", mode: "fresh", timezone: "Asia/Jerusalem" });
    expect(s.schedule(id)).toMatchObject({ name: "Evening", cron: "0 18 * * *", timezone: "Asia/Jerusalem", target: { mode: "fresh" } });
    await s.auto.setScheduleEnabled(s.chat.id, id, false);
    expect(s.schedule(id)).toMatchObject({ enabled: false, next_at: null });
    await s.auto.setScheduleEnabled(s.chat.id, id, true);
    expect(s.schedule(id).next_at).toBeGreaterThan(0);
    await s.auto.deleteSchedule(s.chat.id, id);
    expect(existsSync(join(s.home.path, "schedules", id))).toBe(false);
    await expect(s.auto.deleteSchedule(s.chat.id, id)).rejects.toThrow(/unknown schedule/);
  });
});

describe("firing a schedule", () => {
  test("message mode appends a marked user message to the same chat, runs it, records it and pushes", async () => {
    const s = setup();
    const { id } = await create(s);
    s.clock.set(s.schedule(id).next_at * 1000 + 2000);
    await s.auto.evaluate();
    await s.auto.idle();
    const [user, reply] = s.messages();
    expect(user?.content).toBe("Scheduled: Morning news\n\nSummarise the news");
    expect(reply?.status).toBe("done");
    expect(reply?.content).toContain("answer to: Scheduled: Morning news");
    expect(s.plan.prompts).toHaveLength(1);
    const row = s.schedule(id);
    expect(row.runs[0]).toMatchObject({ status: "ok", message_id: reply?.id });
    expect(row.runs[0].duration_ms).toBeGreaterThanOrEqual(0);
    expect(row.next_at).toBeGreaterThan(s.clock.get() / 1000);
    expect(s.service.store.getChat(s.chat.id)?.unread).toBe(1);
    expect(s.pushes.some((p) => p.category === "schedules" && p.body.includes("Scheduled result: Morning news") && p.tag === `chat:${s.chat.id}`)).toBe(true);
  });

  test("a muted chat schedule still posts into the chat but sends no push", async () => {
    const s = setup();
    const { id } = await create(s);
    expect((await s.cli(["schedule", "mute", id])).code).toBe(0);
    s.clock.set(s.schedule(id).next_at * 1000 + 2000);
    await s.auto.evaluate();
    await s.auto.idle();
    expect(s.messages()).toHaveLength(2);
    expect(s.pushes).toHaveLength(0);
  });

  test("two ticks claim the fire once", async () => {
    const s = setup();
    const { id } = await create(s);
    s.clock.set(s.schedule(id).next_at * 1000 + 1000);
    await Promise.all([s.auto.evaluate(), s.auto.evaluate()]);
    await s.auto.idle();
    expect(s.plan.prompts).toHaveLength(1);
  });

  test("message mode waits in the queue while the chat is busy and never cuts the running reply", async () => {
    const s = setup();
    let release!: () => void;
    s.plan.gate = new Promise<void>((r) => (release = () => { s.plan.gate = null; r(); }));
    s.service.sendMessage(s.chat.id, { content: "long job" });
    await Bun.sleep(30);
    const { id } = await create(s);
    s.clock.set(s.schedule(id).next_at * 1000 + 1000);
    await s.auto.evaluate();
    await Bun.sleep(80);
    expect(s.service.queue.queued(s.chat.id).map((q) => q.text)).toEqual(["Scheduled: Morning news\n\nSummarise the news"]);
    expect(s.plan.prompts).toHaveLength(1);
    release();
    await s.auto.idle();
    expect(s.plan.prompts.map((p) => p.split("\n")[0])).toEqual(["long job", "Scheduled: Morning news"]);
    expect(s.schedule(id).runs[0].status).toBe("ok");
  });

  test("fresh mode runs a new session and posts a titled result block with a link; the chat's own history is untouched", async () => {
    const s = setup();
    const { id } = await create(s, { mode: "fresh" });
    s.clock.set(s.schedule(id).next_at * 1000 + 1000);
    await s.auto.evaluate();
    await s.auto.idle();
    const msgs = s.messages();
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.role).toBe("assistant");
    expect(msgs[0]?.content).toBe("answer to: Summarise the news");
    const parts = JSON.parse(msgs[0]!.parts as string);
    expect(parts[1]).toMatchObject({ type: "automation", kind: "schedule", level: "result", title: "Scheduled result: Morning news", link: "#/schedules" });
    expect(s.service.store.getChat(s.chat.id)?.session_id).toBeNull();
    expect(s.schedule(id).runs[0]).toMatchObject({ status: "ok", message_id: msgs[0]!.id });
    expect(s.pushes.at(-1)?.category).toBe("schedules");
  });

  test("run-now fires once without moving the timetable", async () => {
    const s = setup();
    const { id } = await create(s, { mode: "fresh" });
    const next = s.schedule(id).next_at;
    await s.auto.runNow(s.chat.id, id);
    expect(s.schedule(id).runs[0].status).toBe("ok");
    expect(s.schedule(id).next_at).toBe(next);
    expect(s.auto.scheduleLog(s.chat.id, id)[0]?.status).toBe("ok");
  });
});

describe("missed runs and the grace window", () => {
  test("a run missed inside the grace window fires once on boot", async () => {
    const s = setup();
    const { id } = await create(s, { mode: "fresh" });
    s.clock.set(s.schedule(id).next_at * 1000 + 2 * 3600_000);
    await s.auto.evaluate();
    await s.auto.idle();
    expect(s.plan.sessions).toBe(1);
    expect(s.schedule(id).runs).toHaveLength(1);
    await s.auto.evaluate();
    await s.auto.idle();
    expect(s.plan.sessions).toBe(1);
  });

  test("a run missed outside the grace window is skipped and logged, then the timetable moves on", async () => {
    const s = setup();
    const { id } = await create(s, { mode: "fresh" });
    const due = s.schedule(id).next_at;
    s.clock.set(due * 1000 + 7 * 3600_000);
    await s.auto.evaluate();
    await s.auto.idle();
    expect(s.plan.sessions).toBe(0);
    const row = s.schedule(id);
    expect(row.runs[0]).toMatchObject({ status: "skipped" });
    expect(row.runs[0].note).toMatch(/grace window/);
    expect(row.next_at).toBeGreaterThan(due);
    expect(s.messages()).toHaveLength(0);
  });

  test("the grace window is a setting", async () => {
    const s = setup();
    s.home.write("profiles.json", JSON.stringify({ ...PROFILES, settings: { schedule_grace_hours: 1 } }));
    const { id } = await create(s, { mode: "fresh" });
    s.clock.set(s.schedule(id).next_at * 1000 + 2 * 3600_000);
    await s.auto.evaluate();
    expect(s.schedule(id).runs[0].status).toBe("skipped");
  });
});

describe("failures", () => {
  test("a failed run retries once after 5 minutes, then three in a row pause the schedule with a notice in the chat", async () => {
    const s = setup({ fail: true });
    const { id } = await create(s, { mode: "fresh" });
    const due = s.schedule(id).next_at * 1000;
    s.clock.set(due + 1000);
    await s.auto.evaluate();
    await s.auto.idle();
    let row = s.schedule(id);
    expect([row.runs[0].status, row.consecutive_failures, row.retry_at]).toEqual(["failed", 1, Math.floor((due + 1000) / 1000) + 300]);
    s.clock.set(due + 1000 + 299_000);
    await s.auto.evaluate();
    await s.auto.idle();
    expect(s.plan.sessions).toBe(1);
    s.clock.set(due + 1000 + 301_000);
    await s.auto.evaluate();
    await s.auto.idle();
    row = s.schedule(id);
    expect([s.plan.sessions, row.consecutive_failures, row.retry_at, row.enabled]).toEqual([2, 2, null, true]);
    const nextDue = row.next_at * 1000;
    s.clock.set(nextDue + 1000);
    await s.auto.evaluate();
    await s.auto.idle();
    row = s.schedule(id);
    expect([row.enabled, row.next_at]).toEqual([false, null]);
    expect(row.pause_reason).toMatch(/paused after 3 failed runs/);
    const last = s.messages().at(-1)!;
    expect(last.status).toBe("error");
    expect(JSON.parse(last.parts as string)[1]).toMatchObject({ level: "error", title: "Schedule paused: Morning news" });
    await s.auto.setScheduleEnabled(s.chat.id, id, true);
    expect(s.schedule(id)).toMatchObject({ enabled: true, consecutive_failures: 0, pause_reason: null });
  });

  test("a chat that was archived pauses its schedules with a reason and nothing fires", async () => {
    const s = setup();
    const { id } = await create(s);
    s.service.store.setChatArchived(s.chat.id, true);
    s.clock.set(s.schedule(id).next_at * 1000 + 1000);
    await s.auto.evaluate();
    await s.auto.idle();
    expect(s.schedule(id)).toMatchObject({ enabled: false, pause_reason: "the chat was archived" });
    expect(s.plan.prompts).toHaveLength(0);
  });

  test("a once schedule pauses itself after it ran", async () => {
    const s = setup();
    const { id } = await create(s, { mode: "fresh", once: true });
    s.clock.set(s.schedule(id).next_at * 1000 + 1000);
    await s.auto.evaluate();
    await s.auto.idle();
    expect(s.schedule(id)).toMatchObject({ enabled: false, pause_reason: "ran once" });
  });
});

describe("the bridge: debounce, expiry, archived chats", () => {
  function fakeWatch(s: ReturnType<typeof setup>, id: string, events: Array<{ n: number; text: string }>, state: Record<string, unknown> = {}, meta: Record<string, unknown> = {}): void {
    const dir = join(s.home.path, "watches", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "spec.json"), JSON.stringify({ id, name: "W", interval: 5, deadline: 0, started: "2026-11-16T00:00:00Z", target: { kind: "chat", chat_id: s.chat.id }, meta: { spec: { type: "command", target: "x" }, ...meta } }));
    writeFileSync(join(dir, "state.json"), JSON.stringify({ id, status: "running", events: events.length, pid: process.pid, ...state }));
    writeFileSync(join(dir, "events.jsonl"), events.map((e) => JSON.stringify({ ts: "2026-11-16T00:00:01Z", ...e })).join("\n") + "\n");
  }

  test("events inside the debounce window fold into one message with a count, posted when the window ends", async () => {
    const s = setup();
    s.clock.set(1_800_000_000_000);
    fakeWatch(s, "watch-1", [{ n: 1, text: "a" }, { n: 2, text: "b" }, { n: 3, text: "c" }], {}, { debounce: 60 });
    await s.auto.poll();
    const first = s.messages().map((m) => m.content);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain("(3 events in the debounce window)");
    fakeWatch(s, "watch-1", [{ n: 1, text: "a" }, { n: 2, text: "b" }, { n: 3, text: "c" }, { n: 4, text: "d" }], {}, { debounce: 60 });
    s.clock.set(1_800_000_030_000);
    await s.auto.poll();
    expect(s.messages()).toHaveLength(1);
    s.clock.set(1_800_000_061_000);
    await s.auto.poll();
    expect(s.messages()).toHaveLength(2);
    expect(s.messages()[1]?.content).toContain("d");
  });

  test("an expired monitor says so once", async () => {
    const s = setup();
    fakeWatch(s, "watch-2", [], { status: "done", reason: "max-runtime", pid: null });
    await s.auto.poll();
    await s.auto.poll();
    expect(s.messages().map((m) => m.content)).toEqual(["Monitor expired."]);
  });

  test("an archived chat gets nothing posted", async () => {
    const s = setup();
    fakeWatch(s, "watch-3", [{ n: 1, text: "x" }]);
    s.service.store.setChatArchived(s.chat.id, true);
    await s.auto.poll();
    expect(s.messages()).toHaveLength(0);
  });
});

describe("the agent hears about it once", () => {
  test("the instruction line is appended to the first turn of a session only", async () => {
    const s = setup();
    s.service.sendMessage(s.chat.id, { content: "hello" });
    await s.service.settledAll(s.chat.id);
    s.service.sendMessage(s.chat.id, { content: "again" });
    await s.service.settledAll(s.chat.id);
    expect(s.plan.prompts[0]).toContain("You may suggest /schedule, /loop, /remind or /watch");
    expect(s.plan.prompts[1]).not.toContain("You may suggest /schedule");
  });
});

describe("reminder auto_run", () => {
  test("a prompt reminder with auto_run runs once and sets ran", async () => {
    const s = setup();
    const { deliverReminder } = await import("../reminders/deliver");
    const { listEntries } = await import("../reminders/inbox-store");
    const sch = { id: "r1", name: "r", kind: "reminder", enabled: true, payload: { type: "prompt", prompt: "do it", run_in: "chat", auto_run: true }, target: { kind: "chat", chat_id: s.chat.id, mode: "message" }, channels: [], runs: [], created_at: "2026-01-01T00:00:00Z" } as never;
    await deliverReminder(s.home.path, sch, 1000, { chatExists: () => true, postToChat: () => {} });
    s.home.write("schedules/r1/schedule.json", JSON.stringify(sch));
    await s.auto.autoRunReminders();
    expect(listEntries(s.home.path)[0]!.ran).toBe(true);
    await s.auto.autoRunReminders();
    expect(listEntries(s.home.path)[0]!.ran).toBe(true);
  });
});
