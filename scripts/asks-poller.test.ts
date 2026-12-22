import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollOnce, type Ask } from "./lib/asks-poller.ts";

const asks = (count: number): Ask[] => Array.from(
  { length: count },
  (_, index) => ({ key: `k${index}`, title: `t${index}` }),
);

function options(items: Ask[], sent: string[], fail = false) {
  const directory = mkdtempSync(join(tmpdir(), "asks-"));
  return {
    url: "https://sandbox.test/asks",
    statePath: join(directory, "seen.json"),
    perTick: 5,
    keep: 100,
    fetchAsks: async () => items,
    send: async (text: string) => {
      if (fail) {
        throw new Error("down");
      }
      sent.push(text);
    },
  };
}

test("dedupes delivered asks across polls and reports live source evidence", async () => {
  const sent: string[] = [];
  const poll = options(asks(2), sent);
  expect((await pollOnce(poll)).sent).toBe(2);
  expect((await pollOnce(poll)).sent).toBe(0);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("source=https://sandbox.test/asks");
  expect(sent[0]).toContain("fetched=2, delivered=2");
});

test("caps a tick and leaves suppressed asks eligible for the next poll", async () => {
  const sent: string[] = [];
  const poll = options(asks(8), sent);
  expect(await pollOnce(poll)).toEqual({ fetched: 8, sent: 5, suppressed: 3 });
  expect(sent[0]).toContain("+3 more, retry next poll");
  expect((await pollOnce(poll)).sent).toBe(3);
  expect((await pollOnce(poll)).sent).toBe(0);
});

test("failed send leaves every ask eligible for a retry", async () => {
  const sent: string[] = [];
  const poll = options(asks(1), sent, true);
  await expect(pollOnce(poll)).rejects.toThrow("down");
  poll.send = async (text) => { sent.push(text); };
  expect((await pollOnce(poll)).sent).toBe(1);
});

test("fault replay recovers from a process crash before state save", async () => {
  const sent: string[] = [];
  const poll = options(asks(2), sent);
  poll.send = async (text) => {
    sent.push(text);
    throw new Error("crash after delivery");
  };
  await expect(pollOnce(poll)).rejects.toThrow("crash after delivery");
  poll.send = async (text) => { sent.push(text); };
  expect((await pollOnce(poll)).sent).toBe(2);
  expect(sent).toHaveLength(2);
});

test("corrupt state fails closed instead of redelivering every stored ask", async () => {
  const poll = options(asks(1), []);
  writeFileSync(poll.statePath, "{broken");
  await expect(pollOnce(poll)).rejects.toThrow("asks poller state unreadable");
});

test("keep cap evicts old keys so a later recurrence can be forwarded", async () => {
  const sent: string[] = [];
  const poll = options(asks(3), sent);
  poll.perTick = 3;
  poll.keep = 2;
  await pollOnce(poll);
  const state = JSON.parse(readFileSync(poll.statePath, "utf8")) as Record<string, string>;
  expect(Object.keys(state)).toHaveLength(2);
});


test("invalid limits fail before fetching or sending", async () => {
  const poll = options(asks(1), []);
  poll.perTick = 0;
  await expect(pollOnce(poll)).rejects.toThrow("perTick must be a positive integer");
  poll.perTick = 1;
  poll.keep = Number.NaN;
  await expect(pollOnce(poll)).rejects.toThrow("keep must be a positive integer");
});

test("host-services asks reach the inbox and seen.json", async () => {
  const { withHostServices } = await import("./lib/asks-poller.ts");
  const sent: string[] = [];
  const o = options(withHostServices([{ key: "a", title: "A" }], [{ key: "svc-down", title: "orch stopped" }]), sent);
  expect((await pollOnce(o)).sent).toBe(2);
  expect(sent[0]).toContain("[host-services] orch stopped");
  expect(readFileSync(o.statePath, "utf8")).toContain("host-services:svc-down");
});

import { heartbeatAlert, writeHeartbeat } from "./lib/asks-poller.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { expect as ex, test as tst } from "bun:test";

tst("heartbeat fault injection: missing, stale, corrupt alert; fresh does not", () => {
  const p = joinPath(mkdtempSync(joinPath(tmpdir(), "hb-")), "heartbeat.json");
  ex(heartbeatAlert(p, 60_000)).toContain("dead");
  const t0 = new Date("2026-01-01T00:00:00Z");
  writeHeartbeat(p, t0);
  ex(heartbeatAlert(p, 60_000, new Date(t0.getTime() + 30_000))).toBeNull();
  ex(heartbeatAlert(p, 60_000, new Date(t0.getTime() + 120_000))).toContain("dead");
  Bun.write(p, "{garbage");
  return Bun.sleep(20).then(() => ex(heartbeatAlert(p, 60_000)).toContain("unreadable"));
});
