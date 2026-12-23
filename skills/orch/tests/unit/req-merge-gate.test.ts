import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { classify } from "../../core/runs/idle-autopilot.ts";
import { awaitingPublication } from "../../core/commands/req-flow.ts";
import { pendingEntries, mergedOnTarget, refreshMergeEvidence, transportPrLookup } from "../../core/delivery/merge-gate.ts";

const req: any = { id: "R1", text: "t", status: "implemented", nodes: ["a"], implemented_by: ["a"], evidence: [] };
const nodes: any[] = [{ id: "a", status: "done", result: { verdict: "full" } }];
const sh = (cwd: string, ...c: string[]) => { const r = spawnSync(c[0]!, c.slice(1), { cwd, encoding: "utf8" }); if (r.status !== 0) throw new Error(r.stderr); return (r.stdout ?? "").trim(); };
const verifiers = (home: string) => classify(nodes, [req], new Set(), "/nowhere", undefined, new Set(), new Set(awaitingPublication(home, "r", req) ? ["R1"] : [])).filter((c) => c.cls === "needs-verifier").length;

test("open PR is pending; squash merge on target is detected, persisted, and assigns exactly one verifier", () => {
  const root = mkdtempSync(join(tmpdir(), "orch-mg-"));
  const home = join(root, "home"), repo = join(root, "repo");
  mkdirSync(join(home, "delivery"), { recursive: true }); mkdirSync(repo);
  sh(repo, "git", "init", "-q", "-b", "master");
  sh(repo, "git", "config", "user.email", "t@t"); sh(repo, "git", "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "1\n"); sh(repo, "git", "add", "."); sh(repo, "git", "commit", "-qm", "base");
  sh(repo, "git", "checkout", "-qb", "pr");
  writeFileSync(join(repo, "a.txt"), "1\n2\n"); sh(repo, "git", "commit", "-qam", "feat");
  const head = sh(repo, "git", "rev-parse", "HEAD");
  sh(repo, "git", "checkout", "-q", "master");
  const qf = join(home, "delivery", "queue.json");
  writeFileSync(qf, JSON.stringify({ version: 1, entries: { "r/a": { key: "r/a", run: "r", node: "a", repo, state: "delivered", touched: ["a.txt"], commits: [head], target_branch: "master", delivery_mode: "pr", published_head: head, pr_url: "https://x/pr/1" } } }));
  // before merge: pending, zero verifiers
  expect(pendingEntries(home, "r").length).toBe(1);
  expect(verifiers(home)).toBe(0);
  // fake origin (disposable bare repo): the squash lands there, local clone is stale until refresh
  const origin = join(root, "origin.git");
  sh(root, "git", "init", "-q", "--bare", origin);
  sh(repo, "git", "remote", "add", "origin", origin);
  sh(repo, "git", "push", "-q", "origin", "master");
  const wt = join(root, "wt"); sh(root, "git", "clone", "-q", "-b", "master", origin, wt);
  sh(wt, "git", "config", "user.email", "t@t"); sh(wt, "git", "config", "user.name", "t");
  sh(wt, "git", "fetch", "-q", repo, "pr"); sh(wt, "git", "merge", "--squash", "FETCH_HEAD"); sh(wt, "git", "commit", "-qm", "squash feat");
  const squash = sh(wt, "git", "rev-parse", "HEAD"); sh(wt, "git", "push", "-q", "origin", "master");
  const transport = () => JSON.stringify({ state: "MERGED", headRefOid: head, baseRefName: "master", mergeCommit: { oid: squash } });
  // pure classification: no fetch, no transport, still pending
  expect(pendingEntries(home, "r").length).toBe(1);
  expect(verifiers(home)).toBe(0);
  // explicit refresh (fake transport) fetches origin and persists
  refreshMergeEvidence(home, { transport });
  expect(JSON.parse(readFileSync(qf, "utf8")).entries["r/a"].merged_at).toBeTruthy();
  expect(mergedOnTarget(JSON.parse(readFileSync(qf, "utf8")).entries["r/a"], undefined, transportPrLookup(transport))).toBe(true);
  expect(mergedOnTarget(JSON.parse(readFileSync(qf, "utf8")).entries["r/a"])).toBe(false); // no PR facts, no ancestry: not proven
  expect(verifiers(home)).toBe(1);
});

test("unknown facts fail closed", () => {
  const home = mkdtempSync(join(tmpdir(), "orch-mg-"));
  mkdirSync(join(home, "delivery"));
  writeFileSync(join(home, "delivery", "queue.json"), JSON.stringify({ version: 1, entries: { "r/a": { key: "r/a", run: "r", node: "a", repo: "/nonexistent", state: "delivered", touched: [], commits: [] } } }));
  expect(awaitingPublication(home, "r", req)).toBe("r/a");
  expect(verifiers(home)).toBe(0);
});
