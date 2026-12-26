import { test, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { seedHome, orch, autoCleanup, editJson } from "../helpers";
autoCleanup();

const ENV = { ORCH_TRASH_MOVE: "1", ORCH_RETRO_WRITER: "0", LLM_HUB_URL: "http://127.0.0.1:1", LLM_HUB_KEY: "dummy" };
const LONG_AGO = "2020-01-01T00:00:00Z";
const HEAVY_TEXT = "r".repeat(5000);
const ATTEMPT_LINE = '{"attempt":1}\n';
const ENTRY_BYTES = Buffer.byteLength(HEAVY_TEXT) + Buffer.byteLength(ATTEMPT_LINE);

const runDir = (home: string, id: string): string => join(home, "runs", id);
const tarOf = (home: string, id: string): string => join(home, "runs-archive", `${id}.tar.gz`);

function addHeavyOutput(home: string, id: string): void {
  mkdirSync(join(runDir(home, id), "out", "x"), { recursive: true });
  mkdirSync(join(runDir(home, id), "nodes", "x"), { recursive: true });
  writeFileSync(join(runDir(home, id), "out", "x", "handoff.md"), "handoff\n");
  writeFileSync(join(runDir(home, id), "out", "x", "result.txt"), HEAVY_TEXT);
  writeFileSync(join(runDir(home, id), "nodes", "x", "attempts.jsonl"), ATTEMPT_LINE);
}

/** Starts, fills and finishes runs first. The finished dates are set last, so no `run start` archives one early. */
function seedRuns(home: string, o: ReturnType<typeof orch>): void {
  for (const id of ["old-1", "recent-1", "live-1"]) {
    o("run", "start", `title ${id}`, "--id", id);
    o("node", "add", id, "x", "x");
    editJson(join(runDir(home, id), "state.json"), (s) => { s.nodes[0].status = "done"; });
    addHeavyOutput(home, id);
  }
  o("run", "finish", "old-1", "--force", "--reason", "test");
  o("run", "finish", "recent-1", "--force", "--reason", "test");
  editJson(join(runDir(home, "old-1"), "state.json"), (s) => { s.finished = LONG_AGO; });
  editJson(join(runDir(home, "recent-1"), "state.json"), (s) => { s.finished = new Date(Date.now() - 86400_000).toISOString(); });
}

function filesIn(dir: string): string[] {
  return existsSync(dir) ? (readdirSync(dir, { recursive: true }) as string[]) : [];
}

test("dry run lists the old run, moves nothing, writes no tar", () => {
  const home = seedHome();
  const o = orch(home, ENV);
  seedRuns(home, o);
  const r = o("run", "archive", "--dry-run");
  expect(r.rc).toBe(0);
  expect(r.all).toMatch(/would archive old-1: 2 file\(s\), \d+ bytes/);
  expect(r.all).not.toMatch(/recent-1|live-1/);
  expect(existsSync(join(runDir(home, "old-1"), "out", "x", "result.txt"))).toBe(true);
  expect(existsSync(tarOf(home, "old-1"))).toBe(false);
});

test("archive moves heavy output into one tar, keeps the run readable, and writes summary.json", () => {
  const home = seedHome();
  const o = orch(home, ENV);
  seedRuns(home, o);
  const r = o("run", "archive");
  expect(r.rc).toBe(0);
  expect(r.all).toMatch(/^archived old-1: 2 file\(s\)/m);
  expect(r.all).toMatch(/^archived 1 run\(s\), skipped 2, failed 0$/m);

  const listing = Bun.spawnSync(["tar", "-tzf", tarOf(home, "old-1")]).stdout.toString();
  expect(listing).toContain("out/x/result.txt");
  expect(listing).toContain("nodes/x/attempts.jsonl");
  expect(listing).not.toContain("handoff.md");

  expect(existsSync(join(runDir(home, "old-1"), "out", "x", "result.txt"))).toBe(false);
  expect(existsSync(join(runDir(home, "old-1"), "nodes", "x", "attempts.jsonl"))).toBe(false);
  expect(existsSync(join(runDir(home, "old-1"), "out", "x", "handoff.md"))).toBe(true);
  expect(existsSync(join(runDir(home, "old-1"), "state.json"))).toBe(true);
  expect(filesIn(join(home, ".trash")).some((n) => String(n).endsWith("result.txt"))).toBe(true);

  const state = JSON.parse(readFileSync(join(runDir(home, "old-1"), "state.json"), "utf8")) as { status: string };
  const summary = JSON.parse(readFileSync(join(runDir(home, "old-1"), "summary.json"), "utf8")) as Record<string, any>;
  expect(summary.run_id).toBe("old-1");
  expect(summary.title).toBe("title old-1");
  expect(summary.status).toBe(state.status);
  expect(summary.finish_reason).toBe("test");
  expect(summary.finished).toBe(LONG_AGO);
  expect(summary.nodes.total).toBe(1);
  expect(summary.nodes.by_status).toEqual({ done: 1 });
  expect(summary.requirements.total).toBe(0);
  expect(summary.archive.file).toBe("runs-archive/old-1.tar.gz");
  expect(summary.archive.files).toBe(2);
  expect(summary.archive.bytes_raw).toBe(ENTRY_BYTES);

  expect(o("run", "status", "old-1", "--json").rc).toBe(0);
});

test("the recent run and the running run stay in place", () => {
  const home = seedHome();
  const o = orch(home, ENV);
  seedRuns(home, o);
  o("run", "archive");
  for (const id of ["recent-1", "live-1"]) {
    expect(existsSync(tarOf(home, id))).toBe(false);
    expect(existsSync(join(runDir(home, id), "out", "x", "result.txt"))).toBe(true);
  }
});

test("a second archive run finds nothing new and leaves the tar as it is", () => {
  const home = seedHome();
  const o = orch(home, ENV);
  seedRuns(home, o);
  o("run", "archive");
  const before = readFileSync(tarOf(home, "old-1"));
  const r = o("run", "archive");
  expect(r.rc).toBe(0);
  expect(r.all).toMatch(/^archived 0 run\(s\), skipped 3, failed 0$/m);
  expect(readFileSync(tarOf(home, "old-1")).equals(before)).toBe(true);
});

test("prune keeps an archived run, and run start archives the old run before it prunes", () => {
  const home = seedHome();
  const o = orch(home, ENV);
  seedRuns(home, o);
  o("run", "start", "next", "--id", "next-1");
  expect(existsSync(tarOf(home, "old-1"))).toBe(true);
  expect(existsSync(join(runDir(home, "old-1"), "out", "x", "result.txt"))).toBe(false);
  const pruned = o("prune");
  expect(pruned.rc).toBe(0);
  expect(pruned.all).not.toMatch(/pruned: .*runs\/old-1/);
  expect(existsSync(join(runDir(home, "old-1"), "state.json"))).toBe(true);
  expect(existsSync(join(runDir(home, "old-1"), "summary.json"))).toBe(true);
});
