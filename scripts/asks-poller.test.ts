import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { heartbeatAlert, pollOnce, withHostServices, writeHeartbeat, type Ask } from "./lib/asks-poller.ts";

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
  const sent: string[] = [];
  const o = options(withHostServices([{ key: "a", title: "A" }], [{ key: "svc-down", title: "orch stopped" }]), sent);
  expect((await pollOnce(o)).sent).toBe(2);
  expect(sent[0]).toContain("[host-services] orch stopped");
  expect(readFileSync(o.statePath, "utf8")).toContain("host-services:svc-down");
});

test("heartbeat fault injection: missing, stale, corrupt alert; fresh does not", () => {
  const p = join(mkdtempSync(join(tmpdir(), "hb-")), "heartbeat.json");
  expect(heartbeatAlert(p, 60_000)).toContain("dead");
  const t0 = new Date("2026-01-01T00:00:00Z");
  writeHeartbeat(p, t0);
  expect(heartbeatAlert(p, 60_000, new Date(t0.getTime() + 30_000))).toBeNull();
  expect(heartbeatAlert(p, 60_000, new Date(t0.getTime() + 120_000))).toContain("dead");
  Bun.write(p, "{garbage");
  return Bun.sleep(20).then(() => expect(heartbeatAlert(p, 60_000)).toContain("unreadable"));
});

const start = Date.parse("2026-12-01T00:00:00Z");
const sha: Ask = { key: "sha:deployed-behind-master@2026-12-01T00:00:00Z", id: "sha:deployed-behind-master", title: "Deployed sha differs from master", askedAt: new Date(start).toISOString() };

test("SHA mismatch stays eligible but silent through exactly 15 minutes without delaying other asks", async () => {
  const sent: string[] = [];
  let now = start + 15 * 60_000;
  const poll = { ...options([sha, ...asks(1)], sent), now: () => now, perTick: 1 };
  expect((await pollOnce(poll)).sent).toBe(1);
  expect(sent[0]).not.toContain(sha.title!);
  now++;
  expect((await pollOnce(poll)).sent).toBe(1);
  expect(sent[1]).toContain(sha.title!);
  expect((await pollOnce(poll)).sent).toBe(0);
});

test("an open failed-rollout finding bypasses the SHA grace period", async () => {
  const failure = { key: "failure", id: "failed-rollout:helm", askedAt: sha.askedAt };
  const poll = { ...options([sha, failure], []), now: () => start };
  expect((await pollOnce(poll)).sent).toBe(2);
});

test("host and plain SHA copies use one slot and do not replay when a source disappears", async () => {
  const sent: string[] = [];
  const host = { ...sha, key: "other-key", rolloutStatus: "failed" };
  const poll = { ...options(withHostServices([sha], [host]), sent), now: () => start };
  expect((await pollOnce(poll)).sent).toBe(1);
  expect(sent[0].split(sha.title!)).toHaveLength(2);
  expect(sent[0]).not.toContain("[host-services]");
  poll.fetchAsks = async () => withHostServices([], [host]);
  expect((await pollOnce(poll)).sent).toBe(0);
});

test("an older failed rollout cannot release a new SHA mismatch", async () => {
  const old = { key: "older", id: "failed-rollout:helm", askedAt: new Date(start - 60_000).toISOString() };
  const sent: string[] = [];
  expect((await pollOnce({ ...options([sha, old], sent), now: () => start })).sent).toBe(1);
  expect(sent[0]).not.toContain(sha.title!);
});

test("a host copy that first appears after delivery stays silent when the main feed clears", async () => {
  const host = { ...sha, key: "host-copy" };
  const poll = { ...options([sha], []), now: () => start + 16 * 60_000 };
  expect((await pollOnce(poll)).sent).toBe(1);
  poll.fetchAsks = async () => withHostServices([sha], [host]);
  expect((await pollOnce(poll)).sent).toBe(0);
  poll.fetchAsks = async () => withHostServices([], [host]);
  expect((await pollOnce(poll)).sent).toBe(0);
});
