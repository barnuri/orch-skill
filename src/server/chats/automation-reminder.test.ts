import { expect, test } from "bun:test";
import { join } from "node:path";
import { deliverReminder } from "../reminders/deliver";
import { runReminderPrompt } from "../reminders/do-action";
import { listEntries } from "../reminders/inbox-store";
import { evaluateSchedules } from "../schedules/ticker";
import { ChatAutomation, type Runner, type Spawned } from "./automation";
import { installHooks, setup } from "./automation-fixture";

installHooks();

const prompt = "Inspect the sample inventory.\nReport low stock and expiry dates.";
const week = 7 * 86400;

async function reminder(extra: string[] = []) {
  const s = setup();
  const file = join(s.home.path, "inventory.json");
  const added = await s.cli(["schedule", "add", "--kind", "reminder", "--chat", s.chat.id, "--name", "Stock check",
    "--cron", "0 9 * * *", "--tz", "UTC", "--if-age", `${file}:items[*].checked`, "7d", "--prompt", prompt, ...extra]);
  expect(added.code).toBe(0);
  const id = added.out.trim();
  const due: number = s.schedule(id).next_at;
  s.clock.set(due * 1000);
  const age = (seconds: number) => s.home.write("inventory.json", JSON.stringify({ items: [
    { checked: "2020-01-01T00:00:00Z" }, { checked: new Date((due - seconds) * 1000).toISOString() },
  ] }));
  const tick = async () => {
    const recorded = Promise.withResolvers<string[]>();
    const calls: string[][] = [];
    const spawn = (args: string[]) => {
      calls.push(args);
      recorded.resolve(args);
    };
    evaluateSchedules(s.home.path, s.clock.get(), spawn, deliverReminder);
    evaluateSchedules(s.home.path, s.clock.get(), spawn, deliverReminder);
    const args = await recorded.promise;
    expect(args.slice(0, 3)).toEqual(["schedule", "fired", id]);
    expect((await s.cli(args)).code).toBe(0);
    expect(calls).toHaveLength(1);
    await Promise.all([s.auto.evaluate(), s.auto.evaluate()]);
    await s.auto.idle();
  };
  return { ...s, id, due, age, tick };
}

test("chat evaluation leaves reminders and stale retries to the ticker; one second before seven days skips and advances", async () => {
  const s = await reminder(["--auto-run"]);
  s.age(week - 1);
  expect((await s.cli(["schedule", "record", s.id, "--status", "failed", "--at", String(s.due - 300)])).code).toBe(0);
  expect(s.schedule(s.id).retry_at).toBe(s.due);
  await s.auto.evaluate();
  await s.auto.idle();
  expect(s.messages()).toEqual([]);
  await s.tick();
  const row = s.schedule(s.id);
  expect(row.last_check.result).toBe("skipped");
  expect(row.runs[0].status).toBe("skipped");
  expect(row.next_at).toBeGreaterThan(s.due);
  expect(listEntries(s.home.path)).toEqual([]);
  expect(s.messages()).toEqual([]);
});

test("at exactly seven days chat-first evaluation cannot send just the title or steal the reminder claim", async () => {
  const s = await reminder(["--auto-run"]);
  s.age(week);
  await s.auto.evaluate();
  await s.auto.idle();
  expect(s.messages()).toEqual([]);
  await s.tick();
  expect(s.schedule(s.id).last_check.result).toBe("fired");
  expect(s.schedule(s.id).runs).toHaveLength(1);
  expect(listEntries(s.home.path)).toMatchObject([{ text: prompt, ran: true }]);
  expect(s.messages().filter(m => m.content === `Reminder: ${prompt}`)).toHaveLength(1);
  expect(s.messages().filter(m => m.role === "user").map(m => m.content)).toEqual([prompt]);
});

test("an in-flight auto-run excludes approval and another sweep; a rejected start allows an explicit retry", async () => {
  const s = await reminder(["--auto-run", "--run-in", "new"]);
  const edited = "Inspect the sample shipment and report shortages.";
  await s.auto.editSchedule(s.chat.id, s.id, { prompt: edited });
  const schedule = s.schedule(s.id);
  const { entry } = await deliverReminder(s.home.path, schedule, s.due);
  const pending = Promise.withResolvers<Spawned>();
  const calls: string[][] = [];
  const run: Runner = async args => {
    calls.push([...args]);
    return calls.length === 1 ? pending.promise : { code: 0, out: "started", err: "" };
  };
  const auto = new ChatAutomation(s.service, { home: s.home.path, run });
  const approve = () => runReminderPrompt(s.home.path, s.service, run, entry, schedule);
  const first = auto.autoRunReminders();
  await auto.autoRunReminders();
  expect(await approve()).toMatchObject({ ok: false, status: 409 });
  pending.resolve({ code: 1, out: "", err: "profile unavailable" });
  await first;
  await auto.autoRunReminders();
  expect(calls).toEqual([["start", edited]]);
  expect((await approve()).ok).toBe(true);
  await auto.autoRunReminders();
  expect(calls).toEqual([["start", edited], ["start", edited]]);
  expect(listEntries(s.home.path)).toMatchObject([{ ran: true, state: "done" }]);
});

test("manual reminder checks age, preserves a coincident due time, and waits for approval of the edited prompt", async () => {
  const s = await reminder();
  const edited = "Count the sample boxes.\nList damaged packaging.";
  await s.auto.editSchedule(s.chat.id, s.id, { prompt: edited });
  s.age(week - 1);
  await s.auto.runNow(s.chat.id, s.id);
  expect(s.schedule(s.id).runs[0].status).toBe("skipped");
  expect(listEntries(s.home.path)).toEqual([]);
  s.age(week);
  await s.auto.runNow(s.chat.id, s.id);
  expect(s.schedule(s.id).next_at).toBe(s.due);
  expect(s.messages().map(m => m.content)).toEqual([`Reminder: ${edited}`]);
  const [entry] = listEntries(s.home.path);
  if (!entry) { throw new Error("missing manual fire"); }
  expect(entry).toMatchObject({ ran: false, text: edited });
  const approve = () => runReminderPrompt(s.home.path, s.service, s.cli, entry, s.schedule(s.id));
  expect((await approve()).ok).toBe(true);
  expect(await approve()).toMatchObject({ ok: false, status: 409 });
  await s.tick();
  expect(listEntries(s.home.path)).toHaveLength(2);
  expect(s.messages().filter(m => m.role === "user").map(m => m.content)).toEqual([edited]);
});
