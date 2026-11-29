import { test, expect } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { orch, seedHome, autoCleanup, fakeBin } from "../helpers";
import { buildRunOverview, COMMIT_CAP, resetPullMemo } from "../../core/commands/overview.ts";
import { loadRun, saveRun } from "../../core/state/store.ts";
autoCleanup();

function git(cwd: string, ...args: string[]): string {
  const r = Bun.spawnSync(["git", "-C", cwd, ...args], {
    env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
  });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(r.stderr)}`);
  return new TextDecoder().decode(r.stdout).trim();
}

function commit(repo: string, file: string, subject: string): string {
  writeFileSync(join(repo, file), subject);
  git(repo, "add", file);
  git(repo, "commit", "-q", "-m", subject);
  return git(repo, "rev-parse", "--short", "HEAD");
}

test("buildRunOverview reads repos, commits, PRs, models, skills, nodes and handoffs from a real run", async () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "overview build").out.trim();
  o("node", "add", R, "a", "Node A");
  o("node", "add", R, "b", "Node B");

  // Repo with a GitHub origin: start commit, then two new commits.
  const repo = mkdtempSync(join(tmpdir(), "ov-build-"));
  git(repo, "init", "-q");
  commit(repo, "base.txt", "base");
  const start = git(repo, "rev-parse", "HEAD");
  const c1 = commit(repo, "one.txt", "first change");
  const c2 = commit(repo, "two.txt", "second change");
  git(repo, "remote", "add", "origin", "git@github.com:acme/orch.git");

  // Job files for node a (repo, start commit, model, log with two skill reads) and node b (no repo).
  const jobs = join(home, "jobs");
  mkdirSync(join(jobs, "job-a"), { recursive: true });
  writeFileSync(join(jobs, "job-a", "repo"), repo);
  writeFileSync(join(jobs, "job-a", "start_commit"), start);
  writeFileSync(join(jobs, "job-a", "model_id"), "claude-x");
  writeFileSync(join(jobs, "job-a", "log.plain"), "Read /s/skills/code-gen/SKILL.md\nRead /s/skills/dev-guidelines/SKILL.md\n");
  mkdirSync(join(jobs, "job-b"), { recursive: true });
  writeFileSync(join(jobs, "job-b", "model_id"), "claude-x");

  // Link jobs to nodes through the run state (the store API that dispatch uses).
  const run = await loadRun(home, R);
  if (!run) throw new Error("run missing");
  for (const n of run.nodes as any[]) {
    n.job_id = n.id === "a" ? "job-a" : "job-b";
    n.status = n.id === "a" ? "done" : "running";
  }
  // Handoff for node a only; node b has none.
  mkdirSync(join(home, "runs", R, "out", "a"), { recursive: true });
  writeFileSync(join(home, "runs", R, "out", "a", "handoff.md"), "# done\n");
  await saveRun(home, R, run);
  writeFileSync(join(home, "runs", R, "events.jsonl"), [
    JSON.stringify({ at: "2026-11-28T10:00:00Z", kind: "status", node: "a", from: "ready", to: "running", note: "dispatched worker" }),
    JSON.stringify({ at: "2026-11-28T10:01:00Z", kind: "requirement", node: "a", from: "open", to: "implemented", note: "R1 implemented" }),
    JSON.stringify({ at: "2026-11-28T10:02:00Z", kind: "pull", node: "a", from: null, to: "created", note: "created PR #7" }),
    "not-json",
    JSON.stringify({ at: "2026-11-28T10:03:00Z", kind: "status", node: "a", from: "running", to: "done", note: "worker finished" }),
  ].join("\n") + "\n");

  const fake = fakeBin({ gh: `echo '[{"html_url":"https://github.com/acme/orch/pull/7","number":7,"title":"GENAI-11088: Show PR titles","state":"open","head":{"ref":"feature/pr-titles"}}]'` });
  const oldPath = process.env.PATH;
  let ov;
  try {
    process.env.PATH = `${fake}:${oldPath}`;
    ov = await buildRunOverview(home, R);
  } finally {
    process.env.PATH = oldPath;
  }
  if (!ov) throw new Error("no overview");

  expect(ov.node_count).toBe(2);
  expect(ov.repos).toEqual([{ repo, remote: "github.com/acme/orch", url: "https://github.com/acme/orch", nodes: ["a"], commits: 2 }]);
  expect(ov.commits.map((c) => c.sha)).toEqual([c2, c1]);
  expect(ov.commits[0]?.subject).toBe("second change");
  expect(ov.pull_requests).toEqual([{ repo, url: "https://github.com/acme/orch/pull/7", number: 7, title: "GENAI-11088: Show PR titles", state: "open", branch: "feature/pr-titles" }]);
  expect(ov.session_facts.repos[0]?.pullRequests?.[0]).toMatchObject({ number: 7, title: "GENAI-11088: Show PR titles", branch: "feature/pr-titles" });
  expect(ov.pull_requests_unavailable).toEqual([]);
  expect(ov.models).toEqual([{ name: "claude-x", nodes: 2 }]);
  expect(ov.skills).toEqual([
    { name: "code-gen", nodes: 1 },
    { name: "dev-guidelines", nodes: 1 },
  ]);
  const na = ov.nodes.find((n) => n.id === "a");
  expect(na).toMatchObject({ status: "done", model: "claude-x", repo, skills: ["code-gen", "dev-guidelines"] });
  expect(ov.handoffs.find((h) => h.id === "a")).toMatchObject({ state: "yes", bytes: 7 });
  expect(ov.handoffs.find((h) => h.id === "b")).toMatchObject({ state: "missing", bytes: 0 });
  expect(ov.session_facts.timeline).toEqual([
    expect.objectContaining({ at: "2026-11-28T10:00:00Z", title: "Node A dispatched", repo: "acme/orch" }),
    expect.objectContaining({ kind: "requirement", title: "Node A: requirement status: open to implemented" }),
    expect.objectContaining({ kind: "pull-request", title: "acme/orch: pull request created" }),
    expect.objectContaining({ at: "2026-11-28T10:03:00Z", title: "Node A done" }),
  ]);
}, 60_000);

test("buildRunOverview matches an open PR by worktree branch when commits have no PR link", async () => {
  resetPullMemo();
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "branch fallback").out.trim();
  o("node", "add", R, "a", "Node A");
  const repo = mkdtempSync(join(tmpdir(), "ov-branch-"));
  git(repo, "init", "-q");
  commit(repo, "base.txt", "base");
  const start = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "-b", "orch-attention-pr");
  commit(repo, "work.txt", "work");
  git(repo, "remote", "add", "origin", "git@github.com:acme/orch.git");
  mkdirSync(join(home, "jobs", "job-a"), { recursive: true });
  writeFileSync(join(home, "jobs", "job-a", "repo"), repo);
  writeFileSync(join(home, "jobs", "job-a", "start_commit"), start);
  const run = await loadRun(home, R);
  if (!run) throw new Error("run missing");
  for (const node of run.nodes ?? []) node.job_id = "job-a";
  await saveRun(home, R, run);
  const fake = fakeBin({ gh: `if [[ "$1" == "api" ]]; then echo '[]'; else echo '[{"number":809,"title":"GENAI-11088: Show PR titles","url":"https://github.com/acme/orch/pull/809","state":"OPEN","headRefName":"orch-attention-pr","createdAt":"2099-01-01T00:00:00Z"}]'; fi` });
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = `${fake}:${oldPath}`;
    const overview = await buildRunOverview(home, R);
    expect(overview?.pull_requests).toEqual([{ repo, url: "https://github.com/acme/orch/pull/809", number: 809, title: "GENAI-11088: Show PR titles", state: "OPEN", branch: "orch-attention-pr" }]);
    expect(await buildRunOverview(home, R)).toMatchObject({ pull_requests: overview?.pull_requests });
  } finally {
    process.env.PATH = oldPath;
    resetPullMemo();
  }
}, 60_000);

test("buildRunOverview merges commit PRs with all-state branch PRs and totals duplicate skill names", async () => {
  resetPullMemo();
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "all branch pulls").out.trim();
  o("node", "add", R, "a", "Node A");
  o("node", "add", R, "b", "Node B");
  const repo = mkdtempSync(join(tmpdir(), "ov-all-"));
  git(repo, "init", "-q");
  commit(repo, "base.txt", "base");
  const start = git(repo, "rev-parse", "HEAD");
  git(repo, "checkout", "-q", "-b", "feature");
  commit(repo, "work.txt", "work");
  git(repo, "remote", "add", "origin", "git@github.com:acme/orch.git");
  for (const id of ["a", "b"]) {
    const job = join(home, "jobs", `job-${id}`);
    mkdirSync(job, { recursive: true });
    writeFileSync(join(job, "repo"), repo);
    writeFileSync(join(job, "start_commit"), start);
    writeFileSync(join(job, "log.plain"), "Read /s/skills/orch/SKILL.md\n");
  }
  const run = await loadRun(home, R);
  if (!run) throw new Error("run missing");
  for (const node of run.nodes ?? []) node.job_id = `job-${node.id}`;
  await saveRun(home, R, run);
  const fake = fakeBin({ gh: `if [[ "$1" == "api" ]]; then echo '[{"number":9,"title":"Open","url":"https://github.com/acme/orch/pull/9","state":"OPEN","headRefName":"feature"}]'; else echo '[{"number":8,"title":"Merged","url":"https://github.com/acme/orch/pull/8","state":"MERGED","headRefName":"feature","createdAt":"2099-01-01T00:00:00Z"},{"number":7,"title":"Foreign closed PR","url":"https://github.com/acme/orch/pull/7","state":"CLOSED","headRefName":"feature","createdAt":"2000-01-01T00:00:00Z","updatedAt":"2000-01-01T00:00:00Z"}]'; fi` });
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = `${fake}:${oldPath}`;
    const overview = await buildRunOverview(home, R);
    expect(overview?.pull_requests.map((pull) => pull.number).sort()).toEqual([8, 9]);
    expect(new Set(overview?.pull_requests.map((pull) => pull.number)).size).toBe(2);
    expect(overview?.session_facts.skills).toEqual([{ name: "orch", loads: 2 }]);
    expect(overview?.skills).toEqual([{ name: "orch", nodes: 2 }]);
  } finally {
    process.env.PATH = oldPath;
    resetPullMemo();
  }
}, 60_000);

test("buildRunOverview includes requirement-owned direct commits and excludes unrelated default-branch history", async () => {
  resetPullMemo();
  const home = seedHome();
  const o = orch(home, {});
  const runId = o("run", "start", "direct commits").out.trim();
  o("node", "add", runId, "a", "Node A");
  const repo = mkdtempSync(join(tmpdir(), "ov-direct-"));
  git(repo, "init", "-q");
  commit(repo, "base.txt", "base");
  const start = git(repo, "rev-parse", "HEAD");
  const owned = commit(repo, "owned.txt", "owned direct commit");
  const unrelated = commit(repo, "unrelated.txt", "unrelated later commit");
  const branch = git(repo, "branch", "--show-current");
  git(repo, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
  git(repo, "remote", "add", "origin", "git@github.com:acme/direct.git");
  git(repo, "symbolic-ref", `refs/remotes/origin/HEAD`, `refs/remotes/origin/${branch}`);
  mkdirSync(join(home, "jobs", "job-a"), { recursive: true });
  writeFileSync(join(home, "jobs", "job-a", "repo"), repo);
  writeFileSync(join(home, "jobs", "job-a", "start_commit"), start);
  const run = await loadRun(home, runId);
  if (!run) throw new Error("run missing");
  run.started = "2000-01-01T00:00:00Z";
  for (const node of run.nodes ?? []) node.job_id = "job-a";
  await saveRun(home, runId, run);
  writeFileSync(join(home, "runs", runId, "requirements.json"), JSON.stringify({ requirements: [{ status: "done", nodes: ["a"], reason: `pushed ${owned}`, evidence: [] }] }));
  const fake = fakeBin({ gh: "echo '[]'" });
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = `${fake}:${oldPath}`;
    const overview = await buildRunOverview(home, runId);
    expect(overview?.direct_commits.map((commit) => commit.sha)).toEqual([owned]);
    expect(overview?.direct_commits.map((commit) => commit.sha)).not.toContain(unrelated);
  } finally {
    process.env.PATH = oldPath;
    resetPullMemo();
  }
}, 60_000);

test("buildRunOverview groups worktrees by normalized origin and falls back to path without one", async () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "worktree grouping").out.trim();
  o("node", "add", R, "a", "Node A");
  o("node", "add", R, "b", "Node B");
  o("node", "add", R, "c", "Node C");

  const repoA = mkdtempSync(join(tmpdir(), "ov-worktree-a-"));
  const repoB = mkdtempSync(join(tmpdir(), "ov-worktree-b-"));
  const repoC = mkdtempSync(join(tmpdir(), "ov-no-origin-"));
  for (const repo of [repoA, repoB, repoC]) {
    git(repo, "init", "-q");
    commit(repo, "base.txt", `base ${repo}`);
  }
  git(repoA, "remote", "add", "origin", "git@github.com:acme/orch.git");
  git(repoB, "remote", "add", "origin", "https://github.com/acme/orch");

  for (const [id, repo] of [["a", repoA], ["b", repoB], ["c", repoC]] as const) {
    const job = join(home, "jobs", `job-${id}`);
    mkdirSync(job, { recursive: true });
    writeFileSync(join(job, "repo"), repo);
  }
  const run = await loadRun(home, R);
  if (!run) throw new Error("run missing");
  for (const node of run.nodes ?? []) node.job_id = `job-${node.id}`;
  await saveRun(home, R, run);

  const overview = await buildRunOverview(home, R);
  expect(overview?.repos).toHaveLength(2);
  expect(overview?.repos.find((repo) => repo.repo === repoA)).toMatchObject({ nodes: ["a", "b"], commits: 0 });
  expect(overview?.repos.find((repo) => repo.repo === repoC)).toMatchObject({ nodes: ["c"], commits: 0 });
  expect(overview?.session_facts.repos).toHaveLength(2);
}, 60_000);

test("buildRunOverview returns null for an unknown run and caps commits per repo", async () => {
  const home = seedHome();
  expect(await buildRunOverview(home, "20260101-000000-zzzz")).toBeNull();
  expect(COMMIT_CAP).toBe(20);
});

test("buildRunOverview stops waiting for slow gh lookups after pullsWaitMs and the next build reuses them", async () => {
  resetPullMemo();
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "overview slow gh").out.trim();
  o("node", "add", R, "a", "Node A");
  const repo = mkdtempSync(join(tmpdir(), "ov-slow-"));
  git(repo, "init", "-q");
  commit(repo, "base.txt", "base");
  const start = git(repo, "rev-parse", "HEAD");
  commit(repo, "one.txt", "first change");
  git(repo, "remote", "add", "origin", "git@github.com:acme/slow.git");
  mkdirSync(join(home, "jobs", "job-a"), { recursive: true });
  writeFileSync(join(home, "jobs", "job-a", "repo"), repo);
  writeFileSync(join(home, "jobs", "job-a", "start_commit"), start);
  const run = await loadRun(home, R);
  if (!run) throw new Error("run missing");
  for (const n of run.nodes as any[]) n.job_id = "job-a";
  await saveRun(home, R, run);

  const fake = fakeBin({ gh: `sleep 1; echo '[{"url":"https://github.com/acme/slow/pull/9","number":9,"title":"Slow PR","state":"open"}]'` });
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = `${fake}:${oldPath}`;
    const t0 = performance.now();
    const fast = await buildRunOverview(home, R, { pullsWaitMs: 100 });
    expect(performance.now() - t0).toBeLessThan(900);
    expect(fast?.pull_requests_pending).toBe(true);
    expect(fast?.pull_requests).toEqual([]);
    // The lookup finishes in the background (slow under machine load): poll until it is memoised.
    for (let i = 0; i < 40; i++) {
      const probe = await buildRunOverview(home, R, { pullsWaitMs: 100 });
      if (!probe?.pull_requests_pending) break;
      await Bun.sleep(250);
    }
    const t1 = performance.now();
    const full = await buildRunOverview(home, R, { pullsWaitMs: 100 });
    expect(performance.now() - t1).toBeLessThan(900);
    expect(full?.pull_requests_pending).toBeUndefined();
    expect(full?.pull_requests).toEqual([{ repo, url: "https://github.com/acme/slow/pull/9", number: 9, title: "Slow PR", state: "open", branch: null }]);
  } finally {
    process.env.PATH = oldPath;
    resetPullMemo();
  }
}, 60_000);
