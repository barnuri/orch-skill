import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classify } from "../../core/runs/idle-autopilot.ts";
import { awaitingPublication } from "../../core/commands/req-flow.ts";

const req: any = { id: "R1", text: "t", status: "implemented", nodes: ["a"], implemented_by: ["a"], evidence: [] };
const nodes: any[] = [{ id: "a", status: "done", result: { verdict: "full" } }];

test("F29: unpublished change is neither verified nor rebuilt", () => {
  for (const status of ["implemented", "in_progress"]) {
    const c = classify(nodes, [{ ...req, status }], new Set(), "/nowhere", undefined, new Set(), new Set(["R1"]));
    expect(c[0]!.cls).toBe("active");
  }
  expect(classify(nodes, [req], new Set(), "/nowhere")[0]!.cls).toBe("needs-verifier");
});

test("F29: awaitingPublication reads the delivery queue, empty once delivered", () => {
  const home = mkdtempSync(join(tmpdir(), "orch-f29-"));
  mkdirSync(join(home, "delivery"));
  const q = (state: string) => writeFileSync(join(home, "delivery", "queue.json"), JSON.stringify({ version: 1, entries: { "r/a": { run: "r", node: "a", state } } }));
  q("queued");
  expect(awaitingPublication(home, "r", req)).toBe("r/a");
  q("delivered"); // delivered without merge evidence stays pending
  expect(awaitingPublication(home, "r", req)).toBe("r/a");
  writeFileSync(join(home, "delivery", "queue.json"), JSON.stringify({ version: 1, entries: { "r/a": { run: "r", node: "a", state: "delivered", merged_at: "2026-01-01T00:00:00Z" } } }));
  expect(awaitingPublication(home, "r", req)).toBe("");
});

// ---- merge gate (F29): remote target proof, offline fake git/PR ----
import { entryPending } from "../../core/delivery/merge-gate.ts";
import { mergedOnTarget, pendingEntries, type GitSync } from "../../core/delivery/merge-gate.ts";
import { readFileSync, statSync } from "node:fs";

const ent: any = { key: "r/a", run: "r", node: "a", repo: "/x", touched: ["f.ts"], state: "delivered", target_branch: "main", published_head: "H" };
const fakeGit = (o: { remote?: boolean; headOn?: boolean; mergeOn?: boolean }): GitSync => (_c, cmd) => {
  if (cmd[1] === "rev-parse") return { code: cmd[4]!.startsWith("origin/") && o.remote ? 0 : (cmd[4]!.startsWith("origin/") ? 1 : 0), out: "" }; // local main always exists
  if (cmd[1] === "merge-base") return { code: (cmd[3] === "H" ? o.headOn : o.mergeOn) ? 0 : 1, out: "" };
  return { code: 1, out: "" }; // cherry/diff must never be consulted
};
const pr = (over: any = {}) => () => ({ state: "MERGED", head: "H", base: "main", merge_commit: "M", ...over });

test("F29: delivered fixture needs merged_at; unmerged is pending", () => {
  expect(entryPending({ ...ent, merged_at: "2026-01-01" })).toBe(false);
  expect(entryPending(ent)).toBe(true);
});
test("F29: local ahead of origin, no remote target: not merged", () => {
  expect(mergedOnTarget(ent, fakeGit({ remote: false, headOn: true }))).toBe(false);
});
test("F29: identical files with open PR stay pending", () => {
  expect(mergedOnTarget(ent, fakeGit({ remote: true }), pr({ state: "OPEN" }))).toBe(false);
});
test("F29: head ancestor of remote target is merged", () => {
  expect(mergedOnTarget(ent, fakeGit({ remote: true, headOn: true }))).toBe(true);
});
test("F29: confirmed squash needs matching PR and merge commit on target", () => {
  const g = fakeGit({ remote: true, mergeOn: true });
  expect(mergedOnTarget(ent, g, pr())).toBe(true);
  expect(mergedOnTarget(ent, g, pr({ head: "other" }))).toBe(false);
  expect(mergedOnTarget(ent, g, pr({ base: "dev" }))).toBe(false);
  expect(mergedOnTarget(ent, fakeGit({ remote: true }), pr())).toBe(false);
});
test("F29: missing evidence pending; reads never rewrite; unreadable queue throws", () => {
  const home = mkdtempSync(join(tmpdir(), "orch-f29m-"));
  mkdirSync(join(home, "delivery"));
  const f = join(home, "delivery", "queue.json");
  writeFileSync(f, JSON.stringify({ version: 1, entries: { "r/a": ent } }));
  const before = readFileSync(f, "utf8"), m = statSync(f).mtimeMs;
  expect(pendingEntries(home, "r", fakeGit({ remote: true, headOn: true })).length).toBe(0);
  expect(pendingEntries(home, "r", fakeGit({ remote: true })).length).toBe(1);
  expect(readFileSync(f, "utf8")).toBe(before);
  expect(statSync(f).mtimeMs).toBe(m);
  writeFileSync(f, "{bad");
  expect(() => pendingEntries(home, "r")).toThrow();
  expect(awaitingPublication(home, "r", req)).toContain("unreadable");
});
