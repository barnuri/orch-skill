// `orch run describe <run> "<text>"` sets the optional run description.
// `orch run overview <run> [--json]` builds the run overview: repos, commits, pull requests, models, skills,
// nodes and handoff evidence used by every node. Without --json it writes <run>/overview.html; with --json it
// prints the same data as JSON (the dashboard reads this) and writes nothing.
import { readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { loadRun, saveRun } from "../state/store.ts";
import { paths, orchHome } from "../state/home.ts";
import { currentRunResolve } from "../state/current-run.ts";
import { out } from "../io.ts";
import { errLine } from "./node.ts";
import { nodeUsage } from "../../../../src/shared/run-usage.ts";
import { buildSessionOverview } from "../../../../src/shared/overview/builder.ts";
import { renderToHtml } from "../../../../src/shared/overview/render.ts";
import { readHeadSha } from "../../../../src/server/build/build-service.ts";
import { readCurrent } from "../../../../src/server/build/deploy-status.ts";

export const RUN_DESCRIBE_USAGE = 'dispatch.ts run describe <run-id> "<description>"';
export const RUN_OVERVIEW_USAGE = "dispatch.ts run overview <run-id> [--json]";
export const COMMIT_CAP = 20;

export interface OverviewRepo { repo: string; remote: string | null; url: string | null; nodes: string[]; commits: number }
export interface OverviewCommit { repo: string; sha: string; subject: string }
export interface OverviewDirectCommit { repo: string; sha: string; subject: string; url: string }
export interface OverviewPull { repo: string; url: string; number?: number | null; title?: string | null; state?: string | null; branch?: string | null; }
export interface OverviewCount { name: string; nodes: number }
export interface OverviewNode { id: string; label: string; status: string; profile: string; model: string; repo: string; skills: string[] }
export interface OverviewHandoff { id: string; status: string; state: "yes" | "empty" | "missing"; bytes: number; file: string }

/** The run overview. Mirrored by src/shared/types/run-overview.ts (the dashboard contract); keep both in step. */
export interface RunOverview {
  run_id: string;
  title: string;
  description: string | null;
  status: string;
  started: string | null;
  finished: string | null;
  generated_at: string;
  build: { sha: string; deployedAt: string | null } | null;
  node_count: number;
  repos: OverviewRepo[];
  /** The first COMMIT_CAP commits of each repo, newest first. */
  commits: OverviewCommit[];
  direct_commits: OverviewDirectCommit[];
  pull_requests: OverviewPull[];
  /** Repos whose pull requests could not be checked (gh missing, unauthenticated or offline). */
  pull_requests_unavailable: string[];
  /** True when the build stopped waiting for `gh` (pullsWaitMs): the pull requests may be incomplete and a later build fills them. */
  pull_requests_pending?: boolean;
  models: OverviewCount[];
  skills: OverviewCount[];
  nodes: OverviewNode[];
  handoffs: OverviewHandoff[];
  session_facts: import("../../../../src/shared/overview/types.ts").OverviewFactsInput;
}

async function resolveId(home: string, arg: string): Promise<string | null> {
  try { return await currentRunResolve(home, arg); } catch { return null; }
}

export async function runDescribe(args: string[]): Promise<number> {
  const [arg = "", text = ""] = args;
  if (!arg || !text) return (errLine(`usage: ${RUN_DESCRIBE_USAGE}`), 2);
  const home = orchHome();
  const id = await resolveId(home, arg);
  if (!id) return (errLine(`run describe: no run ${arg}`), 1);
  const run = await loadRun(home, id);
  if (!run) return (errLine(`run describe: no run ${arg}`), 1);
  run.description = text;
  await saveRun(home, id, run);
  out(`described: ${id}\n`);
  return 0;
}

// Skill names read by the agent in a job, from `Read .../skills/<name>/SKILL.md` lines in its log.
export function skillsInLog(log: string): string[] {
  const names = new Set<string>();
  for (const m of log.matchAll(/skills\/([A-Za-z0-9._-]+)\/SKILL\.md/g)) if (m[1]) names.add(m[1]);
  return [...names].sort();
}

const logSkills = new Map<string, { mtimeMs: number; size: number; names: string[] }>();

/** Skill names of one job log. A log that did not change (mtime and size) is not read again; finished jobs never change. */
async function skillsOfLog(file: string): Promise<string[]> {
  try {
    const st = await stat(file);
    const hit = logSkills.get(file);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.names;
    const names = skillsInLog(await readFile(file, "utf8"));
    logSkills.set(file, { mtimeMs: st.mtimeMs, size: st.size, names });
    return names;
  } catch {
    return [];
  }
}

/** Runs a command without blocking the event loop (the dashboard builds overviews in-process). */
async function runAsync(cmd: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<{ code: number; stdout: string }> {
  const proc = Bun.spawn(cmd, { cwd: opts.cwd, env: process.env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const timer = opts.timeout ? setTimeout(() => proc.kill(), opts.timeout) : null;
  try {
    const [stdout, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    return { code, stdout };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const PULL_PARALLEL = 8;
let pullActive = 0;
const pullWaiting: Array<() => void> = [];
/** Runs `job` once fewer than PULL_PARALLEL others run (process-wide, so concurrent overviews share the limit). */
async function pullGate<T>(job: () => Promise<T>): Promise<T> {
  while (pullActive >= PULL_PARALLEL) await new Promise<void>((resolve) => pullWaiting.push(resolve));
  pullActive++;
  try {
    return await job();
  } finally {
    pullActive--;
    pullWaiting.shift()?.();
  }
}

async function gitLog(repo: string, start: string): Promise<string[]> {
  if (!repo || !start) return [];
  const r = await runAsync(["git", "-C", repo, "log", "--first-parent", "--format=%h %s", `${start}..HEAD`]);
  if (r.code !== 0) return [];
  return r.stdout.split("\n").filter((l) => l.trim() !== "");
}

async function defaultBranch(repo: string): Promise<string> {
  const originHead = await runAsync(["git", "-C", repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  const branch = originHead.stdout.trim().replace(/^origin\//, "");
  if (originHead.code === 0 && branch) return branch;
  for (const candidate of ["main", "master"]) {
    const exists = await runAsync(["git", "-C", repo, "rev-parse", "--verify", `refs/remotes/origin/${candidate}`]);
    if (exists.code === 0) return candidate;
  }
  return "";
}

async function commitsSince(repo: string, branch: string, since: string): Promise<Array<{ sha: string; subject: string }>> {
  if (!branch || !since) return [];
  const result = await runAsync(["git", "-C", repo, "log", `--since=${since}`, "--format=%H%x09%s", `refs/remotes/origin/${branch}`]);
  if (result.code !== 0) return [];
  return result.stdout.split("\n").filter(Boolean).flatMap((line) => {
    const tab = line.indexOf("\t");
    return tab < 0 ? [] : [{ sha: line.slice(0, tab), subject: line.slice(tab + 1) }];
  });
}

async function isReachable(repo: string, sha: string, branch: string): Promise<boolean> {
  if (!branch || !sha) return false;
  const result = await runAsync(["git", "-C", repo, "merge-base", "--is-ancestor", sha, `refs/remotes/origin/${branch}`]);
  return result.code === 0;
}

async function commitSubject(repo: string, sha: string): Promise<string> {
  const result = await runAsync(["git", "-C", repo, "log", "-1", "--format=%s", sha]);
  return result.code === 0 ? result.stdout.trim() : "";
}

function mergedBranches(commits: string[]): string[] {
  return [...new Set(commits.flatMap((commit) => {
    const branch = commit.match(/^\w+ Merge (?:remote-tracking branch 'origin\/|branch ')([^']+)'/)?.[1];
    return branch && branch !== "master" && branch !== "main" ? [branch] : [];
  }))];
}

/** `owner/repo` of a GitHub origin remote, or "" when the repo has no GitHub origin. */
export function normalizeRemote(remote: string): string {
  const value = remote.trim().replace(/\/$/, "").replace(/\.git$/, "");
  if (!value) {
    return "";
  }
  const scp = value.match(/^(?:[^@/]+@)?([^:/]+):([^/].*)$/);
  if (scp?.[1] && scp[2]) {
    return `${scp[1].toLowerCase()}/${scp[2].toLowerCase()}`;
  }
  try {
    const url = new URL(value);
    return `${url.hostname.toLowerCase()}${url.port ? `:${url.port}` : ""}/${url.pathname.replace(/^\//, "").toLowerCase()}`;
  } catch {
    return value.toLowerCase();
  }
}

export function githubSlug(remote: string): string {
  const normalized = normalizeRemote(remote);
  return normalized.startsWith("github.com/") ? normalized.slice("github.com/".length) : "";
}

interface PullRecord extends Omit<OverviewPull, "repo"> {
  createdAt?: string | null;
  updatedAt?: string | null;
}

function parsePulls(stdout: string): PullRecord[] {
  try {
    const value = JSON.parse(stdout);
    const rows = Array.isArray(value) ? value : [value];
    return rows.flatMap((row) => {
      if (!row || typeof row !== "object") return [];
      const url = typeof row.url === "string" ? row.url : typeof row.html_url === "string" ? row.html_url : "";
      if (!url) return [];
      return [{
        url,
        number: typeof row.number === "number" ? row.number : null,
        title: typeof row.title === "string" ? row.title : null,
        state: typeof row.state === "string" ? row.state : null,
        branch: typeof row.headRefName === "string" ? row.headRefName : typeof row.head?.ref === "string" ? row.head.ref : null,
        createdAt: typeof row.createdAt === "string" ? row.createdAt : typeof row.created_at === "string" ? row.created_at : null,
        updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : typeof row.updated_at === "string" ? row.updated_at : null,
      }];
    });
  } catch {
    return stdout.split("\n").map((url) => url.trim()).filter(Boolean).map((url) => ({ url }));
  }
}

/** Pull requests that contain a commit, from `gh api`. `null` when gh cannot answer. */
export async function pullsForCommit(repo: string, slug: string, sha: string): Promise<PullRecord[] | null> {
  const r = await runAsync(["gh", "api", `repos/${slug}/commits/${sha}/pulls`], { cwd: repo, timeout: 10_000 }).catch(() => null);
  if (r === null || r.code !== 0) return null;
  return parsePulls(r.stdout);
}

export async function pullsForBranch(repo: string, branch: string): Promise<PullRecord[] | null> {
  const r = await runAsync(["gh", "pr", "list", "--state", "all", "--head", branch, "--json", "number,title,url,state,headRefName,createdAt,updatedAt"], { cwd: repo, timeout: 10_000 }).catch(() => null);
  if (r === null || r.code !== 0) return null;
  return parsePulls(r.stdout);
}

const PULL_MEMO_OK_MS = 15 * 60_000;
const PULL_MEMO_FAIL_MS = 60_000;
const pullMemo = new Map<string, { at: number; value: Promise<PullRecord[] | null> }>();
const directCommitMemo = new Map<string, { at: number; value: Promise<{ branch: string; reachable: boolean; subject: string }> }>();

/** Shared PR lookups stay memoised per process for 15 minutes (failures for 1 minute). */
async function pullsMemo(key: string, lookup: () => Promise<PullRecord[] | null>): Promise<PullRecord[] | null> {
  const hit = pullMemo.get(key);
  if (hit && Date.now() - hit.at < PULL_MEMO_OK_MS) return hit.value;
  const entry = { at: Date.now(), value: pullGate(lookup) };
  pullMemo.set(key, entry);
  void entry.value.then((v) => { if (v === null) entry.at = Date.now() - PULL_MEMO_OK_MS + PULL_MEMO_FAIL_MS; });
  return entry.value;
}

/** Test hook: forget every memoised pull request lookup. */
export function resetPullMemo(): void {
  pullMemo.clear();
  directCommitMemo.clear();
}

function directCommitFactsMemo(repo: string, sha: string): Promise<{ branch: string; reachable: boolean; subject: string }> {
  const key = `${repo}@${sha}`;
  const hit = directCommitMemo.get(key);
  if (hit && Date.now() - hit.at < PULL_MEMO_OK_MS) return hit.value;
  const value = (async () => {
    const branch = await defaultBranch(repo);
    const [reachable, subject] = await Promise.all([isReachable(repo, sha, branch), commitSubject(repo, sha)]);
    return { branch, reachable, subject };
  })();
  directCommitMemo.set(key, { at: Date.now(), value });
  return value;
}

/** Handoff state of one node from its out dir: `yes` with bytes, `empty` or `missing`. */
async function handoffOf(outDir: string): Promise<{ state: "yes" | "empty" | "missing"; bytes: number; file: string }> {
  const file = join(outDir, "handoff.md");
  try {
    const st = await stat(file);
    return { state: st.size > 0 ? "yes" : "empty", bytes: st.size, file };
  } catch {
    return { state: "missing", bytes: 0, file };
  }
}

const OVERVIEW_ACTIVITY_CAP = 200;
const OVERVIEW_ACTIVITY_LINES = 2_000;

function shortRepoLabel(repo: string, remote: string): string {
  const slug = githubSlug(remote);
  return slug || repo.split("/").filter(Boolean).pop() || repo;
}

function activityFromEvent(event: Record<string, unknown>, nodes: Map<string, Record<string, any>>, repos: Map<string, string>): import("../../../../src/shared/overview/types.ts").OverviewActivityInput | null {
  const at = typeof event.at === "string" ? event.at : "";
  const kind = typeof event.kind === "string" ? event.kind : "activity";
  if (!at) return null;
  const nodeId = typeof event.node === "string" ? event.node : "";
  const node = nodeId ? nodes.get(nodeId) : undefined;
  const nodeLabel = node ? String(node.label ?? node.id) : nodeId;
  const from = typeof event.from === "string" ? event.from : "";
  const to = typeof event.to === "string" ? event.to : "";
  const note = typeof event.note === "string" ? event.note : typeof event.text === "string" ? event.text : "";
  const repoPath = node && typeof node.repo === "string" ? node.repo : "";
  const repo = repoPath ? repos.get(repoPath) ?? repoPath.split("/").filter(Boolean).pop() ?? repoPath : null;
  if (kind === "dispatch" || (kind === "status" && to === "running")) {
    return { kind: "node", at, title: `${nodeLabel || "Node"} dispatched`, detail: note || `${nodeLabel || "Node"} started.`, repo };
  }
  if (kind === "status" && ["done", "error", "failed"].includes(to)) {
    return { kind: "node", at, title: `${nodeLabel || "Node"} ${to === "done" ? "done" : "failed"}`, detail: note || `Status changed from ${from || "unknown"} to ${to}.`, repo };
  }
  if (kind === "requirement" || /requirement/i.test(note)) {
    const transition = from && to ? `: ${from} to ${to}` : " changed";
    return { kind: "requirement", at, title: `${nodeLabel ? `${nodeLabel}: ` : ""}requirement status${transition}`, detail: note || null, repo };
  }
  if (/\bPR\b|pull request|merged/i.test(`${kind} ${note}`)) {
    const action = /merged/i.test(`${kind} ${note}`) ? "merged" : "created";
    return { kind: "pull-request", at, title: `${repo ? `${repo}: ` : ""}pull request ${action}`, detail: note || null, repo };
  }
  return null;
}

async function overviewTimeline(home: string, id: string, nodes: Array<Record<string, any>>, repos: Map<string, { path: string; remote: string | null }>, resolvedRepos: Map<string, string>): Promise<import("../../../../src/shared/overview/types.ts").OverviewActivityInput[]> {
  const nodeById = new Map(nodes.map((node) => [String(node.id), { ...node, repo: resolvedRepos.get(String(node.id)) ?? node.repo }]));
  const repoLabels = new Map([...repos.values()].map((repo) => [repo.path, shortRepoLabel(repo.path, repo.remote ?? "")]));
  const lines = (await readFile(paths.runEvents(home, id), "utf8").catch(() => "")).split("\n").filter(Boolean);
  const events: import("../../../../src/shared/overview/types.ts").OverviewActivityInput[] = [];
  for (const line of lines.slice(-OVERVIEW_ACTIVITY_LINES)) {
    try {
      const activity = activityFromEvent(JSON.parse(line) as Record<string, unknown>, nodeById, repoLabels);
      if (activity) events.push(activity);
    } catch {
      continue;
    }
  }
  for (const node of nodes) {
    const repoPath = resolvedRepos.get(String(node.id)) ?? (typeof node.repo === "string" ? node.repo : "");
    const repo = repoPath ? repoLabels.get(repoPath) ?? repoPath.split("/").filter(Boolean).pop() ?? repoPath : null;
    const label = String(node.label ?? node.id);
    const dispatchedAt = node.dispatched_at ?? node.started;
    if (typeof dispatchedAt === "string") events.push({ kind: "node", at: dispatchedAt, title: `${label} dispatched`, repo });
    if (typeof node.finished_at === "string" || typeof node.finished === "string") {
      const at = node.finished_at ?? node.finished;
      events.push({ kind: "node", at, title: `${label} ${node.status === "error" || node.status === "failed" ? "failed" : "done"}`, repo });
    }
  }
  return events
    .sort((left, right) => left.at.localeCompare(right.at))
    .filter((event, index, all) => all.findIndex((other) => other.at === event.at && other.title === event.title) === index)
    .slice(-OVERVIEW_ACTIVITY_CAP);
}

function countBy(items: string[]): OverviewCount[] {
  const m = new Map<string, number>();
  for (const i of items) m.set(i, (m.get(i) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, nodes]) => ({ name, nodes }));
}

function overviewBuild(home: string): { sha: string; deployedAt: string | null } | null {
  const deployed = readCurrent(home);
  if (deployed) return { sha: deployed.sha, deployedAt: deployed.deployed_at };
  const root = dirname(dirname(dirname(dirname(import.meta.dir))));
  const sha = readHeadSha(root);
  return sha ? { sha, deployedAt: null } : null;
}

/** Builds the overview of one run from its state, job files, out dirs and git. `null` when the run does not exist. */
export interface BuildOverviewOptions {
  /** Longest wait for the `gh` pull request lookups. Past it the overview is returned with `pull_requests_pending`; the lookups finish in the background. Default: wait for all. */
  pullsWaitMs?: number;
}

export async function buildRunOverview(home: string, id: string, opts: BuildOverviewOptions = {}): Promise<RunOverview | null> {
  const run = await loadRun(home, id);
  if (!run) return null;
  const nodes: any[] = run.nodes ?? [];
  const runStarted = typeof run.started === "string" ? Date.parse(run.started) : Number.NaN;
  const repos = new Map<string, { path: string; remote: string | null; nodes: string[]; commits: string[]; starts: string[]; branches: string[]; explicitPullUrls: Set<string>; candidateShas: Set<string> }>();
  const requirementData = JSON.parse(await readFile(join(paths.runs(home), id, "requirements.json"), "utf8").catch(() => "{}")) as { requirements?: Array<Record<string, unknown>> };
  const nodeRepoKeys = new Map<string, string>();
  const models: string[] = [];
  const skills: string[] = [];
  const nodeRows: OverviewNode[] = [];
  const handoffs: OverviewHandoff[] = [];

  // Every node is read at once: each needs four small files, a log scan and one stat, all independent.
  const perNode = await Promise.all(nodes.map(async (n) => {
    const jobDir = n.job_id ? join(paths.jobs(home), String(n.job_id)) : "";
    const read = (f: string) => (jobDir ? readFile(join(jobDir, f), "utf8").then((t) => t.trim()).catch(() => "") : Promise.resolve(""));
    const [repo, start, model, used] = await Promise.all([read("repo"), read("start_commit"), read("model_id"), jobDir ? skillsOfLog(join(jobDir, "log.plain")) : Promise.resolve([] as string[])]);
    const outDir = typeof n.out_dir === "string" && n.out_dir !== "" ? n.out_dir : paths.runOutDir(home, id, String(n.id));
    const origin = repo ? await runAsync(["git", "-C", repo, "remote", "get-url", "origin"]) : { code: 1, stdout: "" };
    const branch = repo ? await runAsync(["git", "-C", repo, "branch", "--show-current"]) : { code: 1, stdout: "" };
    const handoff = await readFile(join(outDir, "handoff.md"), "utf8").catch(() => "");
    const evidence = [handoff, JSON.stringify(n)].join("\n");
    const explicitPullUrls = new Set(
      [...evidence.matchAll(/https:\/\/[^\s<>)`]+?\/(?:pull|pulls)\/\d+\b/g)].map((match) => match[0].replace(/[.,;:]$/, "")),
    );
    return { n, repo, branch: branch.code === 0 ? branch.stdout.trim() : "", remote: origin.code === 0 ? normalizeRemote(origin.stdout) : "", start, model, used, h: await handoffOf(outDir), explicitPullUrls };
  }));
  for (const { n, repo, branch, remote, start, model, used, h, explicitPullUrls } of perNode) {
    skills.push(...used);
    if (model) models.push(model);
    if (repo) {
      const key = remote || repo;
      const r = repos.get(key) ?? { path: repo, remote: remote || null, nodes: [], commits: [], starts: [], branches: [], explicitPullUrls: new Set<string>(), candidateShas: new Set<string>() };
      r.nodes.push(String(n.id));
      nodeRepoKeys.set(String(n.id), key);
      for (const url of explicitPullUrls) r.explicitPullUrls.add(url);
      if (branch && !r.branches.includes(branch)) r.branches.push(branch);
      if (start) {
        r.starts.push(start);
      }
      repos.set(key, r);
    }
    nodeRows.push({ id: String(n.id), label: String(n.label ?? ""), status: String(n.status ?? ""), profile: String(n.profile ?? ""), model, repo, skills: used });
    handoffs.push({ id: String(n.id), status: String(n.status ?? ""), state: h.state, bytes: h.bytes, file: h.file });
  }

  for (const requirement of requirementData.requirements ?? []) {
    if (requirement.status !== "done") continue;
    const nodeIds = Array.isArray(requirement.nodes) ? requirement.nodes.map(String) : [];
    const evidence = Array.isArray(requirement.evidence) ? requirement.evidence : [];
    const text = [requirement.reason, ...evidence.flatMap((item) => item && typeof item === "object" && "note" in item ? [item.note] : [])].filter((value): value is string => typeof value === "string").join("\n");
    const shas = [...text.matchAll(/\b[0-9a-f]{7,40}\b/gi)].map((match) => match[0].toLowerCase());
    for (const nodeId of nodeIds) {
      const key = nodeRepoKeys.get(nodeId);
      const repo = key ? repos.get(key) : undefined;
      if (repo) for (const sha of shas) repo.candidateShas.add(sha);
    }
  }

  const repoRows: OverviewRepo[] = [];
  const commits: OverviewCommit[] = [];
  const repoDefaultBranches = new Map<string, string>();
  await Promise.all([...repos].map(async ([, r]) => {
    const commitLists = await Promise.all(r.starts.map((start) => gitLog(r.path, start)));
    r.commits = [...new Set(commitLists.flat())];
  }));
  for (const [, r] of repos) {
    const [host = "", ...parts] = (r.remote ?? "").split("/");
    repoRows.push({ repo: r.path, remote: r.remote, url: r.remote && parts.length >= 2 ? `https://${host}/${parts.join("/")}` : null, nodes: r.nodes, commits: r.commits.length });
    for (const c of r.commits.slice(0, COMMIT_CAP)) {
      const sp = c.indexOf(" ");
      commits.push({ repo: r.path, sha: sp < 0 ? c : c.slice(0, sp), subject: sp < 0 ? "" : c.slice(sp + 1) });
    }
  }

  // Every repo and every commit is asked at once, at most PULL_PARALLEL `gh` processes together: the calls are network waits.
  const pulls: OverviewPull[] = [];
  const directCommits: OverviewDirectCommit[] = [];
  const pullsUnavailable: string[] = [];
  const done = new Map<string, { pulls: PullRecord[]; unavailable: boolean }>();
  const lookups = [...repos].map(async ([remote, r]) => {
    const slug = githubSlug(remote);
    if (slug === "") return;
    const shas = r.commits.slice(0, COMMIT_CAP).map((c) => c.split(" ")[0] ?? "").filter((sha) => sha !== "");
    const found = await Promise.all(shas.map((sha) => pullsMemo(`${slug}@${sha}`, () => pullsForCommit(r.path, slug, sha))));
    const commitPulls = found.flatMap((rows) => rows ?? []);
    const branch = await defaultBranch(r.path);
    if (branch) repoDefaultBranches.set(r.path, branch);
    const sinceCommits = Number.isNaN(runStarted) ? [] : await commitsSince(r.path, branch, run.started ?? "");
    const candidateFacts = await Promise.all([...r.candidateShas].map(async (sha) => {
      const facts = await directCommitFactsMemo(r.path, sha);
      const fullSha = await runAsync(["git", "-C", r.path, "rev-parse", "--verify", `${sha}^{commit}`]);
      return facts.reachable && fullSha.code === 0
        ? { sha: fullSha.stdout.trim(), subject: facts.subject, branch: facts.branch, reachable: facts.reachable }
        : null;
    }));
    const sinceShas = new Set(sinceCommits.map((commit) => commit.sha));
    const commitFacts = candidateFacts.filter((fact): fact is NonNullable<typeof fact> => fact !== null && sinceShas.has(fact.sha));
    const byUrl = new Map<string, PullRecord>();
    const branchNames = [...new Set([...r.branches, ...mergedBranches(r.commits)])];
    const branches = await Promise.all(branchNames.map((branch) => pullsMemo(`${slug}@head:${branch}:all`, () => pullsForBranch(r.path, branch))));
    const branchPulls = branches.flatMap((rows) => rows ?? []).filter((pull) => {
      if (!pull.branch || !branchNames.includes(pull.branch)) return false;
      if (Number.isNaN(runStarted)) return false;
      const createdAt = pull.createdAt ? Date.parse(pull.createdAt) : Number.NaN;
      const updatedAt = pull.updatedAt ? Date.parse(pull.updatedAt) : Number.NaN;
      return (!Number.isNaN(createdAt) && createdAt >= runStarted) || (!Number.isNaN(updatedAt) && updatedAt >= runStarted);
    });
    for (const pull of [...commitPulls, ...branchPulls]) {
      const sameRunEvidence = r.explicitPullUrls.has(pull.url)
        || commitPulls.some((candidate) => candidate.url === pull.url);
      if (!sameRunEvidence && !branchPulls.includes(pull)) continue;
      byUrl.set(pull.number === null ? pull.url.toLowerCase() : `${slug}#${pull.number}`, pull);
    }
    const pullRecords = [...byUrl.values()];
    const commitPullsByFullSha = await Promise.all(commitFacts.map(async (commit) => ({ sha: commit.sha, pulls: await pullsMemo(`${slug}@${commit.sha}`, () => pullsForCommit(r.path, slug, commit.sha)) })));
    const commitsInPulls = new Set(commitPullsByFullSha.filter((row) => (row.pulls?.length ?? 0) > 0).map((row) => row.sha));
    for (const fact of commitFacts) {
      if (!fact.reachable || commitsInPulls.has(fact.sha)) continue;
      directCommits.push({
        repo: r.path,
        sha: fact.sha.slice(0, 7),
        subject: fact.subject,
        url: `https://github.com/${slug}/commit/${fact.sha}`,
      });
    }
    done.set(r.path, { pulls: pullRecords, unavailable: [...found, ...branches].some((rows) => rows === null) });
  });
  let pending = false;
  const all = Promise.all(lookups);
  if (opts.pullsWaitMs === undefined) await all;
  else {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), opts.pullsWaitMs); });
    pending = (await Promise.race([all.then(() => "done" as const), timeout])) === "timeout";
    clearTimeout(timer);
    if (pending) void all.catch(() => undefined);
  }
  for (const [repo, row] of done) {
    if (row.unavailable) pullsUnavailable.push(repo);
    for (const { createdAt: _createdAt, updatedAt: _updatedAt, ...pull } of row.pulls) pulls.push({ repo, ...pull });
  }

  const usageByRepo = new Map<string, { usd: number | null; tokens: number | null; models: Array<{ name: string; usd: number | null; tokens: number | null }> }>();
  for (const node of perNode) {
    if (!node.repo) continue;
    const representativePath = repos.get(node.remote || node.repo)?.path ?? node.repo;
    const read = nodeUsage(node.n);
    const modelName = node.n.actual_model ?? node.n.main_model ?? node.n.model_id ?? node.n.model ?? "unknown";
    const value = usageByRepo.get(representativePath) ?? { usd: 0, tokens: 0, models: [] };
    value.usd = (value.usd ?? 0) + (read.usd ?? 0);
    value.tokens = (value.tokens ?? 0) + (read.tokens ?? 0);
    value.models.push({ name: String(modelName), usd: read.usd, tokens: read.tokens });
    usageByRepo.set(representativePath, value);
  }
  const generatedAt = new Date().toISOString();
  const build = overviewBuild(home);
  const resolvedNodeRepos = new Map(perNode.map((node) => [String(node.n.id), node.repo]));
  const timeline = await overviewTimeline(home, id, nodes, repos, resolvedNodeRepos);
  const session_facts = {
    schemaVersion: 1 as const,
    id,
    title: String(run.title ?? ""),
    description: run.description ? String(run.description) : null,
    status: String(run.status ?? ""),
    startedAt: run.started ?? null,
    finishedAt: run.finished ?? null,
    generatedAt,
    build,
    usage: {
      usd: [...usageByRepo.values()].reduce((sum, value) => sum + (value.usd ?? 0), 0),
      tokens: [...usageByRepo.values()].reduce((sum, value) => sum + (value.tokens ?? 0), 0),
      models: [...usageByRepo.values()].flatMap((value) => value.models),
    },
    repos: repoRows.map((repo) => ({
      name: repo.remote ?? repo.repo,
      remote: repo.remote,
      url: repo.url,
      path: repo.repo,
      usage: usageByRepo.get(repo.repo),
      defaultBranch: repoDefaultBranches.get(repo.repo) ?? null,
      commits: commits.filter((commit) => commit.repo === repo.repo),
      directCommits: directCommits.filter((commit) => commit.repo === repo.repo).map(({ sha, subject, url }) => ({ sha, subject, url })),
      pullRequests: pulls.filter((pull) => pull.repo === repo.repo).map(({ url, number, title, state, branch }) => ({ url, number, title, state, branch })),
    })),
    skills: countBy(skills).map(({ name, nodes: loads }) => ({ name, loads })),
    stalled: nodes.filter((node) => node.stalled).map((node) => ({ label: "Session work", reason: String(node.stalled_reason ?? "No activity reported."), since: node.owner_idle_since ?? node.last_activity ?? null })),
    timeline,
    waiting: nodes.filter((node) => node.status === "waiting" || node.needs_user || node.hold).map((node) => ({ label: "Session work", reason: String(node.needs_user ?? node.hold ?? "Dependency not ready.") })),
  } satisfies import("../../../../src/shared/overview/types.ts").OverviewFactsInput;
  return {
    run_id: id,
    title: String(run.title ?? ""),
    description: run.description ? String(run.description) : null,
    status: String(run.status ?? ""),
    started: run.started ?? null,
    finished: run.finished ?? null,
    generated_at: generatedAt,
    build,
    node_count: nodes.length,
    repos: repoRows,
    commits,
    direct_commits: directCommits,
    pull_requests: pulls,
    pull_requests_unavailable: pullsUnavailable,
    ...(pending ? { pull_requests_pending: true } : {}),
    models: countBy(models),
    skills: countBy(skills),
    nodes: nodeRows,
    handoffs,
    session_facts,
  };
}

/** The overview as one self-contained HTML page. */
export function renderOverviewHtml(o: RunOverview): string {
  return renderToHtml(buildSessionOverview(o.session_facts));
}

export async function runOverview(args: string[]): Promise<number> {
  const json = args.includes("--json");
  const arg = args.find((a) => !a.startsWith("--")) ?? "";
  if (!arg) return (errLine(`usage: ${RUN_OVERVIEW_USAGE}`), 2);
  const home = orchHome();
  const id = await resolveId(home, arg);
  if (!id) return (errLine(`run overview: no run ${arg}`), 1);
  const overview = await buildRunOverview(home, id);
  if (!overview) return (errLine(`run overview: no run ${arg}`), 1);
  if (json) {
    out(`${JSON.stringify(overview)}\n`);
    return 0;
  }
  const file = join(paths.runs(home), id, "overview.html");
  await writeFile(file, renderOverviewHtml(overview));
  out(`${file}\n`);
  return 0;
}
