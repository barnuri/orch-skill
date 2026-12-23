import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { orch, seedHome } from "../helpers/index.ts";
import { loadQueue, saveQueue, updateQueue, withQueueLock } from "../../core/delivery/queue.ts";
import { reconcileMerged, refreshMergeEvidence } from "../../core/delivery/merge-gate.ts";

const ent = (key: string, extra: any = {}) => ({ key, run: "r1", node: key.split("/")[1], repo: "/fake/repo", branch: "b", worktree: "/w", commits: [], touched: [], state: "delivered", group: null, refused_reason: null, enqueued_at: "2020", target_branch: "master", published_head: "h-" + key, pr_url: "u", ...extra });
const seed = (home: string, entries: any[]) => saveQueue(home, { version: 1, entries: Object.fromEntries(entries.map((e) => [e.key, e])) } as any);

test("dry-run autopilot makes zero git/ghx calls and zero queue writes", async () => {
  const home = seedHome();
  const bin = mkdtempSync(join(tmpdir(), "orch-fakebin-")), log = join(bin, "calls.log");
  for (const c of ["git", "ghx"]) { writeFileSync(join(bin, c), `#!/bin/sh\necho ${c} "$@" >> ${log}\nexit 1\n`); chmodSync(join(bin, c), 0o755); }
  const dir = join(home, "runs", "r1"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ run_id: "r1", title: "t", status: "running", idle_autopilot: true, edges: [], nodes: [] }));
  writeFileSync(join(dir, "requirements.json"), JSON.stringify({ requirements: [] }));
  seed(home, [ent("r1/a")]);
  const qf = join(home, "delivery", "queue.json"), before = readFileSync(qf, "utf8");
  const oldPath = process.env.PATH; process.env.PATH = `${bin}:${oldPath}`;
  try { const r = await orch(home)("run", "autopilot", "r1", "--dry-run"); expect(r.rc).toBe(0); } finally { process.env.PATH = oldPath; }
  expect(existsSync(log)).toBe(false);
  expect(readFileSync(qf, "utf8")).toBe(before);
});

test("reconcile: interleaved writers lose nothing; merged_at kept; lock free during checks; scoped to run", () => {
  const home = mkdtempSync(join(tmpdir(), "orch-q-"));
  seed(home, [ent("r1/a"), ent("r1/b"), ent("r2/c", { run: "r2" }), ent("r1/d", { state: "queued" })]);
  let calls = 0, lockedDuring = false;
  const git = (_c: string, cmd: string[]) => {
    calls++;
    if (calls === 1) {
      // a concurrent writer acts mid-check: this would deadlock/throw if the refresh held the lock during network work
      updateQueue(home, (q) => { q.entries["r1/new"] = ent("r1/new", { state: "queued" }) as any; q.entries["r1/d"]!.state = "delivered"; q.entries["r1/b"]!.published_head = "changed"; return true; });
      lockedDuring = false;
    }
    return { code: 0, out: "" };
  };
  reconcileMerged(home, "NOW", git as any, undefined, "r1");
  const q = loadQueue(home).entries as any;
  expect(q["r1/new"]).toBeTruthy();                       // concurrent enqueue kept
  expect(q["r1/d"].state).toBe("delivered");              // concurrent state kept
  expect(q["r1/d"].merged_at).toBeUndefined();            // not proven by this refresh
  expect(q["r1/a"].merged_at).toBe("NOW");                // unchanged identity merged
  expect(q["r1/b"].merged_at).toBeUndefined();            // identity changed: skipped
  expect(q["r2/c"].merged_at).toBeUndefined();            // other run untouched
  expect(lockedDuring).toBe(false);
  withQueueLock(home, () => 1);                           // lock released
});

test("refresh only fetches the current run's repos", () => {
  const home = mkdtempSync(join(tmpdir(), "orch-q-"));
  seed(home, [ent("r1/a", { repo: "/x" }), ent("r2/c", { run: "r2", repo: "/y" })]);
  const seen: string[] = [];
  refreshMergeEvidence(home, { run: "r1", git: ((cwd: string) => { seen.push(cwd); return { code: 1, out: "" }; }) as any, transport: () => null });
  expect([...new Set(seen)]).toEqual(["/x"]);
});

test("deliver-style update keeps a merged_at set by a concurrent reconcile", () => {
  const home = mkdtempSync(join(tmpdir(), "orch-q-"));
  seed(home, [ent("r1/a", { state: "grouped", published_head: undefined })]);
  updateQueue(home, (q) => { (q.entries["r1/a"] as any).merged_at = "M"; q.entries["r1/z"] = ent("r1/z", { state: "queued" }) as any; return true; });
  updateQueue(home, (cur) => { cur.entries["r1/a"] = { ...cur.entries["r1/a"]!, state: "delivered" } as any; return true; });
  const q = loadQueue(home).entries as any;
  expect(q["r1/a"].merged_at).toBe("M"); expect(q["r1/z"]).toBeTruthy();
});
