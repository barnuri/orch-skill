import { test, expect } from "bun:test";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { orch, seedHome, waitUntil, cleanEnv, DISPATCH, autoCleanup } from "../helpers";
autoCleanup();

const base = { ORCH_WAIT_POLL_SECS: "0.1", ORCH_WAIT_HEALTH_SECS: "1", ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_CACHE_SECS: "0" };
const orchMsgs = (home: string, R: string) => {
  const d = join(home, "runs", R, "inbox", "orch");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(d, f), "utf8"))) : [];
};
const ends = (home: string, R: string) => orchMsgs(home, R).filter((m) => String(m.text).startsWith("node-end "));
const spawnWatch = (home: string, R: string) =>
  Bun.spawn(["bun", DISPATCH, "run", "watch", R], { env: cleanEnv({ HARNESS_ORCH_HOME: home, ...base }), stdout: "pipe", stderr: "pipe" });

test("two nodes end while watch lives: one durable message each; a plain run wait does not hide them; restart does not duplicate", async () => {
  const home = seedHome();
  const o = orch(home, base);
  const R = o("run", "start", "wake run").out.trim();
  o("node", "add", R, "a", "A");
  o("node", "add", R, "b", "B");
  const w1 = spawnWatch(home, R);
  await waitUntil(() => existsSync(join(home, "runs", R, "wait.watch.cursor")), 90);
  o("node", "update", R, "a", "running", "--owner", "coordinator");
  o("node", "update", R, "b", "running", "--owner", "coordinator");
  o("node", "update", R, "a", "done");
  o("node", "update", R, "b", "done");
  // A coordinator-side read must not consume what the watch still has to deliver.
  o("run", "wait", R, "--timeout", "2");
  await waitUntil(() => ends(home, R).length === 2, 90);
  const keys = ends(home, R).map((m) => String(m.text)).sort();
  expect(keys[0]).toMatch(/^node-end a#\d+:done/);
  expect(keys[1]).toMatch(/^node-end b#\d+:done/);
  // Missing ack: the messages stay in the inbox (not lost) and the ledger holds both keys.
  expect(existsSync(join(home, "runs", R, "node-end.ledger.json"))).toBe(true);
  w1.kill();
  await w1.exited;
  const w2 = spawnWatch(home, R);
  await Bun.sleep(3000);
  expect(ends(home, R).length).toBe(2); // restart: no duplicates
  o("run", "finish", R, "--status", "cancelled");
  expect(await w2.exited).toBe(0);
});

test("a node that ends while no watch runs is replayed once on the next watch start", async () => {
  const home = seedHome();
  const o = orch(home, base);
  const R = o("run", "start", "replay run").out.trim();
  o("node", "add", R, "a", "A");
  o("node", "update", R, "a", "running", "--owner", "coordinator");
  o("node", "update", R, "a", "done");
  o("run", "wait", R, "--timeout", "2"); // another reader advances the shared cursor
  expect(ends(home, R).length).toBe(0);
  const w = spawnWatch(home, R);
  await waitUntil(() => ends(home, R).length === 1, 90);
  await Bun.sleep(2500);
  expect(ends(home, R).length).toBe(1);
  o("run", "finish", R, "--status", "cancelled");
  await w.exited;
});

test("no cross-run delivery", async () => {
  const home = seedHome();
  const o = orch(home, base);
  const R1 = o("run", "start", "one").out.trim();
  const R2 = o("run", "start", "two").out.trim();
  o("node", "add", R1, "a", "A");
  o("node", "update", R1, "a", "running", "--owner", "coordinator");
  o("node", "update", R1, "a", "done");
  const w = spawnWatch(home, R1);
  await waitUntil(() => ends(home, R1).length === 1, 90);
  expect(ends(home, R2).length).toBe(0);
  o("run", "finish", R1, "--status", "cancelled");
  await w.exited;
});

test("last node ends and the run closes at once: the wake still arrives before watch exits", async () => {
  const home = seedHome();
  const o = orch(home, base);
  const R = o("run", "start", "last wake").out.trim();
  o("node", "add", R, "a", "A");
  const w = spawnWatch(home, R);
  await waitUntil(() => existsSync(join(home, "runs", R, "wait.watch.cursor")), 90);
  o("node", "update", R, "a", "running", "--owner", "coordinator");
  o("node", "update", R, "a", "done");
  o("run", "finish", R, "--status", "done", "--force", "--reason", "test");
  expect(await w.exited).toBe(0);
  expect(ends(home, R).length).toBe(1);
});
