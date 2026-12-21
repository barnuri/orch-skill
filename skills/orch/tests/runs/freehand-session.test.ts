import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { captureFreehandSession, freehandSession } from "../../core/adapters/freehand-session.ts";
import { autoCleanup, fakeBin, nodeOf, orch, pidAlive, seedHome, waitUntil } from "../helpers";

autoCleanup();

const session = "20261220-143646-abcdef";
const path = `C:\\sessions\\${session}`;

test("captures chunked session events immediately and accepts older result-only output", () => {
  const saved: string[] = [];
  const capture = captureFreehandSession((value) => saved.push(value));
  capture('noise\n{"type":"sess');
  capture('ion","id":"first"}\n{"type":"tool_start","id":"tool"}\n');
  expect(saved).toEqual(["first"]);
  capture(JSON.stringify({ type: "result", session: path }));
  capture("");
  expect(saved).toEqual(["first", path]);
  expect(freehandSession("35223a65-60fa-414f-8653-3c14bbc434ba")).toBe("");
  expect(freehandSession(null)).toBe("");
  expect(freehandSession("ses_foreign")).toBe("");
});

function fixture(event: object, code = 2, ...flags: string[]) {
  const home = seedHome();
  const calls = join(home, "calls");
  const bin = fakeBin({ freehand: `#!/usr/bin/env bun
import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + "\\n");
console.log(JSON.stringify(${JSON.stringify(event)}));
process.exit(${code});` });
  const o = orch(home, { HOME: home, FREEHAND_HOME: join(home, "freehand"), ORCH_AUTO_RETRY_BASE_SECS: "1", ORCH_HERDR: "0", ORCH_FREEHAND_CONTAINER: "1", PATH: [bin, process.env.PATH].join(delimiter) });
  expect(o("run", "start", "session", "--id", "r1").rc).toBe(0);
  expect(o("node", "add", "r1", "work", "test").rc).toBe(0);
  const result = o("node", "dispatch", "r1", "work", "freehand", "ORIGINAL TASK", "--provider", "anthropic", ...flags);
  expect(result.rc, result.all).toBe(0);
  const node = () => nodeOf(home, "r1", "work");
  const job = () => join(home, "jobs", node().job_id);
  const wait = async () => {
    const dir = job();
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    expect(await waitUntil(() => existsSync(join(dir, "exit_code")) && !pidAlive(pid), 10)).toBeTrue();
    expect(readFileSync(join(dir, "exit_code"), "utf8").trim(), readFileSync(join(dir, "log"), "utf8")).toBe(String(code));
  };
  const argv = (): string[][] => readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  return { o, job, node, wait, argv };
}

test("sync and automatic retry use a result-only session path and send a continuation", async () => {
  const f = fixture({ type: "result", session: path, summary: "partial" });
  await f.wait();
  expect(readFileSync(join(f.job(), "session"), "utf8").trim()).toBe(path);
  expect(f.o("run", "sync", "r1", "--no-retry").rc).toBe(0);
  expect(f.node().session).toBe(path);
  expect(await waitUntil(() => Date.now() >= Date.parse(f.node().next_retry_at), 5)).toBeTrue();
  expect(f.o("run", "sync", "r1").all).toContain("auto-retried: work");
  await f.wait();
  const args = f.argv()[1] ?? [];
  expect(args.slice(args.indexOf("--resume"), args.indexOf("--resume") + 2)).toEqual(["--resume", session]);
  expect(args[1]).not.toContain("ORIGINAL TASK");
}, 30000);

test("boot resume reads the job before sync and preserves the stored task", async () => {
  const f = fixture({ type: "session", id: session });
  await f.wait();
  expect(f.o("run", "pause", "r1").rc).toBe(0);
  expect(f.o("run", "resume", "r1").rc).toBe(0);
  await f.wait();
  expect(f.argv()[1]).toContain(session);
  expect(f.argv()[1]?.[1]).not.toContain("ORIGINAL TASK");
  expect(f.node().prompt).toBe("ORIGINAL TASK");
}, 30000);

test("a tool event without a session cannot trigger replay", async () => {
  const f = fixture({ type: "tool_start", id: "tool" });
  await f.wait();
  expect(existsSync(join(f.job(), "session"))).toBeFalse();
  expect(f.node().session).toBeNull();
  expect(f.o("run", "resume", "r1").rc).toBe(1);
  expect(f.o("run", "sync", "r1", "--no-retry").rc).toBe(0);
  expect(await waitUntil(() => Date.now() >= Date.parse(f.node().next_retry_at), 5)).toBeTrue();
  expect(f.o("run", "sync", "r1").all).toContain("no captured FreeHand session");
  expect(f.node().status).toBe("error");
  expect(f.argv()).toHaveLength(1);
}, 30000);

test("missing session errors do not loop even when an explicit resume was requested", async () => {
  const f = fixture({ type: "result", status: "error", error_code: "session_not_found" }, 2, "--resume=gone");
  await f.wait();
  expect(f.o("run", "resume", "r1").all).toContain("manual correction (session_not_found)");
  expect(f.o("run", "sync", "r1", "--no-retry").rc).toBe(0);
  expect(await waitUntil(() => Date.now() >= Date.parse(f.node().next_retry_at), 5)).toBeTrue();
  expect(f.o("run", "sync", "r1").all).toContain("manual correction (session_not_found)");
  expect(f.argv()).toHaveLength(1);
}, 30000);

test("boot resume leaves a completed job for sync", async () => {
  const f = fixture({ type: "result", session: path }, 0);
  await f.wait();
  const original = f.job();
  expect(f.o("run", "resume", "r1").rc).toBe(0);
  expect(f.job()).toBe(original);
  expect(f.argv()).toHaveLength(1);
}, 30000);

test("explicit resume wins over the captured session", async () => {
  const f = fixture({ type: "session", id: session }, 2, "--resume=chosen");
  await f.wait();
  expect(f.o("run", "resume", "r1").rc).toBe(0);
  await f.wait();
  expect(f.argv()[1]?.filter((arg) => arg.startsWith("--resume"))).toEqual(["--resume=chosen"]);
}, 30000);
