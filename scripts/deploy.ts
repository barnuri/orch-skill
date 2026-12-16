#!/usr/bin/env bun
// Deploy a committed ref to the always-on service, from a deploy checkout that never holds edits.
//
//   deploy.ts [--ref REF] [--dry-run] [--skip-checks]   REF defaults to origin/master (master when there is no origin)
//
// Gate: for an origin/* ref the GitHub checks of the commit decide: all green deploys, any running waits (exit 0,
// nothing recorded), any failed refuses. For a local ref (no origin) the local typecheck and fast tier decide.
// ORCH_DEPLOY_LOCAL_CHECKS=1 runs the local checks too. ORCH_DEPLOY_CHECKS_CMD (sh -c "<cmd> <sha>", prints
// success|pending|failure) replaces the GitHub query in tests.
// --skip-checks (the owner's opt-in): a failed or pending GitHub gate does not stop the deploy, the local typecheck and
// tests run instead, and history.jsonl records "checks skipped by the owner" with the failing checks.
// Per host: the gate waits only for the checks of this host's OS (macOS jobs on a Mac, Windows jobs on Windows); a name
// with no OS word applies everywhere (scripts/lib/check-os.ts). serve.json "deploy" holds check_os_map (name -> OS for
// odd names), flake_names (default ["usage-report"]: a failed job whose log names one with a timeout is rerun once) and
// pending_timeout_minutes (default 60). history.jsonl records waited, ignored and failed checks and "waiting for <names>".
// Steps: update <home>/deploy/orch-skill (git worktree, detached) to REF, link or install node_modules,
// run the gate, point the service at the checkout and restart it, wait until
// /api/build reports the sha. Any failure keeps (or restores) the previous sha and exits 1 with the reason.
// Records <home>/deploy/current.json and history.jsonl. A lock stops two deploys at once.
//
// Env seams (tests): ORCH_DEPLOY_REPO, ORCH_DEPLOY_TYPECHECK_CMD, ORCH_DEPLOY_TEST_CMD (sh -c, run in the checkout),
// ORCH_SERVICE_SH (service script), ORCH_DEPLOY_HEALTH_URL, ORCH_DEPLOY_HEALTH_TIMEOUT_MS, ORCH_DEPLOY_HOST_OS (macos|windows|linux),
// ORCH_DEPLOY_PENDING_TIMEOUT_MS, ORCH_DEPLOY_LOG_CMD and ORCH_DEPLOY_RERUN_CMD (sh -c "<cmd> <job id>").
// ORCH_DEPLOY_CHECKS_CMD may print a JSON array of {name,status,conclusion,id} instead of a state word.
import { announceDeploy } from "./lib/deploy-notice";
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { safeDirectoryArgs } from "../src/server/build/git-safe.ts";
import { deployCheckout, deployDir, readCurrent } from "../src/server/build/deploy-status.ts";
import type { DeployCurrent } from "../src/server/build/deploy-status.ts";
import type { CheckPlan, CheckRun } from "./lib/check-os.ts";
import { hostOs } from "./lib/check-os.ts";
import { DEFAULT_GATE_CONFIG, evaluateGate } from "./lib/deploy-gate.ts";
import type { GateConfig } from "./lib/deploy-gate.ts";
import { REPO_DIR, run, shellCommand, sleep } from "./lib/util.ts";

const HOME = process.env["HARNESS_ORCH_HOME"] || join(homedir(), ".harness-orch");
const REPO = process.env["ORCH_DEPLOY_REPO"] || REPO_DIR;
const DIR = deployDir(HOME);
const CHECKOUT = deployCheckout(HOME);
const LOCK = join(DIR, "lock.d");
const BUN = process.execPath;

// A git hook runs with GIT_DIR, GIT_INDEX_FILE and friends set to the committing checkout; git in the deploy checkout must not inherit them.
for (const k of Object.keys(process.env)) if (/^GIT_(DIR|INDEX_FILE|WORK_TREE|PREFIX|OBJECT_DIRECTORY|COMMON_DIR|REFLOG_ACTION)$/.test(k)) delete process.env[k];

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const skipChecks = args.includes("--skip-checks");
const SKIPPED_NOTE = "checks skipped by the owner";
const refIdx = args.indexOf("--ref");
const hasOrigin = (): boolean => run(["git", ...safeDirectoryArgs(REPO), "remote", "get-url", "origin"], { cwd: REPO }).code === 0;
const ref = refIdx >= 0 ? (args[refIdx + 1] ?? "master") : hasOrigin() ? "origin/master" : "master";
const remoteRef = ref.startsWith("origin/");

const log = (s: string): void => void process.stdout.write(`deploy: ${s}\n`);
const git = (cwd: string, ...a: string[]) => run(["git", ...safeDirectoryArgs(cwd), ...a], { cwd });
let attempted: string | null = null;
let checksInfo: Record<string, unknown> | null = null;
const history = (e: Record<string, unknown>): void => appendFileSync(join(DIR, "history.jsonl"), JSON.stringify({ at: new Date().toISOString(), ref, ...(checksInfo ? { checks: checksInfo } : {}), ...e }) + "\n");
const WAITING = join(DIR, "waiting.json");
interface Waiting { sha: string; since: string; last: string; retried: string[]; timed_out: boolean }
const readWaiting = (commit: string): Waiting => {
  try {
    const w = JSON.parse(readFileSync(WAITING, "utf8")) as Waiting;
    if (w.sha === commit) return { ...w, retried: w.retried ?? [] };
  } catch {}
  return { sha: commit, since: new Date().toISOString(), last: "", retried: [], timed_out: false };
};
const writeWaiting = (w: Waiting): void => writeFileSync(WAITING, JSON.stringify(w) + "\n");
const gateConfig = (): GateConfig => {
  try {
    const d = (JSON.parse(readFileSync(join(HOME, "serve.json"), "utf8")) as { deploy?: Partial<GateConfig> }).deploy ?? {};
    return {
      check_os_map: d.check_os_map && typeof d.check_os_map === "object" ? d.check_os_map : DEFAULT_GATE_CONFIG.check_os_map,
      flake_names: Array.isArray(d.flake_names) ? d.flake_names : DEFAULT_GATE_CONFIG.flake_names,
      pending_timeout_minutes: Number(d.pending_timeout_minutes) > 0 ? Number(d.pending_timeout_minutes) : DEFAULT_GATE_CONFIG.pending_timeout_minutes,
    };
  } catch {
    return DEFAULT_GATE_CONFIG;
  }
};

function fail(reason: string, tests = "not run"): never {
  mkdirSync(DIR, { recursive: true });
  history({ ok: false, reason, tests, sha: attempted, kept: readCurrent(HOME)?.sha ?? null });
  process.stderr.write(`deploy failed: ${reason}\n`);
  unlock();
  process.exit(1);
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function lock(): void {
  mkdirSync(DIR, { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      mkdirSync(LOCK);
      writeFileSync(join(LOCK, "pid"), String(process.pid));
      return;
    } catch {
      const pid = Number(readFileSync(join(LOCK, "pid"), "utf8").trim() || 0);
      if (pid > 0 && alive(pid)) {
        process.stderr.write(`deploy failed: another deploy is running (pid ${pid})\n`);
        process.exit(1);
      }
      try {
        unlinkSync(join(LOCK, "pid"));
        rmdirSync(LOCK);
      } catch {}
    }
  }
  process.stderr.write("deploy failed: cannot take the lock\n");
  process.exit(1);
}

function unlock(): void {
  try {
    unlinkSync(join(LOCK, "pid"));
    rmdirSync(LOCK);
  } catch {}
}

function sh(cmd: string, cwd: string, env?: Record<string, string | undefined>): { code: number; out: string } {
  const r = run(shellCommand(cmd), { cwd, env });
  return { code: r.code, out: `${r.out}${r.err}` };
}

/** Runs a program with its arguments directly, no shell: quoting a path with spaces through cmd.exe breaks on Windows. */
function exec(argv: string[], cwd: string, env?: Record<string, string | undefined>): { code: number; out: string } {
  const r = run(argv, { cwd, env });
  return { code: r.code, out: `${r.out}${r.err}` };
}

/** The last lines of a check's output, for the failure reason (a single empty last line told nothing). */
function tailLines(out: string, n = 3): string {
  return out.split("\n").map((l) => l.trim()).filter(Boolean).slice(-n).join(" | ");
}

function ensureModules(): void {
  if (!existsSync(join(CHECKOUT, "package.json"))) return;
  const nm = join(CHECKOUT, "node_modules");
  const lock = (d: string): string => (existsSync(join(d, "bun.lock")) ? readFileSync(join(d, "bun.lock"), "utf8") : "");
  if (existsSync(nm) && !lstatSync(nm).isSymbolicLink()) {
    if (lock(CHECKOUT) === "") return;
  }
  if (lock(CHECKOUT) === lock(REPO) && existsSync(join(REPO, "node_modules"))) {
    if (!existsSync(nm)) symlinkSync(join(REPO, "node_modules"), nm, "junction");
    return;
  }
  if (existsSync(nm) && lstatSync(nm).isSymbolicLink()) unlinkSync(nm);
  const r = run([BUN, "install", "--frozen-lockfile"], { cwd: CHECKOUT });
  if (r.code !== 0) fail(`bun install failed: ${r.out.trim().split("\n").slice(-1)[0] ?? ""}`);
}

async function healthy(sha: string): Promise<boolean> {
  const url = process.env["ORCH_DEPLOY_HEALTH_URL"] || `http://127.0.0.1:${readPort()}/api/build`;
  const deadline = Date.now() + Number(process.env["ORCH_DEPLOY_HEALTH_TIMEOUT_MS"] || 90_000);
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (r.ok) {
        const b = (await r.json()) as { head?: string | null };
        if (b.head === sha) return true;
      }
    } catch {}
    await sleep(1000);
  }
  return false;
}

function readPort(): string {
  try {
    return String((JSON.parse(readFileSync(join(HOME, "serve.json"), "utf8")) as { port?: number }).port ?? 6724);
  } catch {
    return "6724";
  }
}

/** The checkout the installed service unit runs from (`service.ts root`), or null when it cannot say. */
function serviceRoot(): string | null {
  const svc = process.env["ORCH_SERVICE_SH"] || join(REPO, "scripts/service.ts");
  const r = run([BUN, svc, "root"], { env: { HARNESS_ORCH_HOME: HOME } });
  const line = r.out.trim().split("\n").pop() ?? "";
  return r.code === 0 && line !== "" ? line : null;
}

function restart(): { code: number; out: string } {
  const svc = process.env["ORCH_SERVICE_SH"] || join(REPO, "scripts/service.ts");
  return run([BUN, svc, "restart", "--root", CHECKOUT], { env: { HARNESS_ORCH_HOME: HOME } });
}

if (remoteRef && !process.env["ORCH_DEPLOY_NO_FETCH"]) git(REPO, "fetch", "-q", "origin");
const sha = git(REPO, "rev-parse", "--verify", `${ref}^{commit}`);
if (sha.code !== 0) {
  process.stderr.write(`deploy failed: cannot resolve ref ${ref}\n`);
  process.exit(1);
}
const target = sha.out.trim();
attempted = target;
const prev = readCurrent(HOME);

if (dryRun) {
  log(`ref ${ref} -> ${target}`);
  log(`current: ${prev ? `${prev.sha} (${prev.deployed_at})` : "none"}`);
  log(`checkout: ${CHECKOUT} (${existsSync(CHECKOUT) ? "exists" : "git worktree add --detach"}), then git checkout --detach ${target.slice(0, 7)}`);
  log("node_modules: link the repo's when bun.lock is identical, else bun install --frozen-lockfile");
  log(`skip-checks: ${skipChecks ? "on (GitHub gate bypassed, local checks run)" : "off"}`);
  log(`gate: only the checks of this host's OS (${process.env["ORCH_DEPLOY_HOST_OS"] || hostOs()}); the others are listed as ignored`);
  log(`gate: ${remoteRef || process.env["ORCH_DEPLOY_CHECKS_CMD"] ? "GitHub checks of the commit (pending waits, failure refuses)" : "local checks"}`);
  log(`local checks in the checkout: ${process.env["ORCH_DEPLOY_TYPECHECK_CMD"] || "bun scripts/typecheck.ts"}; ${process.env["ORCH_DEPLOY_TEST_CMD"] || "bun skills/orch/tests/run.ts"}`);
  log(`service: service.ts restart --root ${CHECKOUT}; the unit must run from that checkout; wait for /api/build head = ${target.slice(0, 7)}`);
  log(`on failure: keep ${prev ? prev.sha.slice(0, 7) : "nothing (no previous deploy)"}, roll the service back, exit 1`);
  log(`record: ${join(DIR, "current.json")}, ${join(DIR, "history.jsonl")}; lock ${LOCK}`);
  process.exit(0);
}

lock();
if (prev?.sha === target && (await healthy(target))) {
  log(`already deployed ${target.slice(0, 7)}`);
  unlock();
  process.exit(0);
}

// 1. gate, before the checkout moves: GitHub checks of this host's OS for a pushed ref.
const waiting = readWaiting(target);
const gate = remoteRef || process.env["ORCH_DEPLOY_CHECKS_CMD"] ? githubChecks(target, waiting.retried) : { state: "none", detail: "", plan: null, retried: [] as string[] };
if (gate.plan) checksInfo = checksSummary(gate.plan, gate.retried.length ? gate.retried : waiting.retried);
if (gate.retried.length) {
  waiting.retried = [...waiting.retried, ...gate.retried];
  writeWaiting(waiting);
}
// The owner opted out of the GitHub gate: the local checks below replace it.
const skipped = skipChecks && (gate.state === "failure" || gate.state === "pending");
if (skipped) log(`${SKIPPED_NOTE}: ${gate.detail}`);
if (gate.state === "pending" && !skipped) waitOrGiveUp(waiting, gate.detail, gate.plan?.pending ?? []);
if (gate.state === "failure" && !skipped) fail(`GitHub checks failed: ${gate.detail}`, "failed");

// 2. checkout
if (!existsSync(join(CHECKOUT, ".git"))) {
  git(REPO, "worktree", "prune");
  const w = git(REPO, "worktree", "add", "--detach", CHECKOUT, target);
  if (w.code !== 0) fail(`worktree add failed: ${w.out.trim().slice(-200)}`);
} else {
  git(CHECKOUT, "reset", "--hard", "-q");
  const c = git(CHECKOUT, "checkout", "--detach", "-f", "-q", target);
  if (c.code !== 0) fail(`checkout failed: ${c.out.trim().slice(-200)}`);
}
ensureModules();

// 3. local checks, in the checkout (a local ref, or when asked).
if (gate.state === "none" || skipped || process.env["ORCH_DEPLOY_LOCAL_CHECKS"] === "1") localChecks();

function localChecks(): void {
const typecheckOverride = process.env["ORCH_DEPLOY_TYPECHECK_CMD"];
const tc = typecheckOverride ? sh(typecheckOverride, CHECKOUT) : exec([BUN, "scripts/typecheck.ts"], CHECKOUT);
if (tc.code !== 0) restoreAndFail(`typecheck failed: ${tailLines(tc.out)}`, "typecheck failed");
// Deploy checks correctness, not speed: a loaded machine must not block a deploy on the fast tier's time cap.
const testOverride = process.env["ORCH_DEPLOY_TEST_CMD"];
// The fast test tier crashes the Windows runtime (it is not a Windows suite; CI runs a Windows subset). Windows deploys
// run the typecheck only, unless the owner opts in with ORCH_DEPLOY_LOCAL_TESTS=1 or sets ORCH_DEPLOY_TEST_CMD.
if (process.platform === "win32" && !testOverride && process.env["ORCH_DEPLOY_LOCAL_TESTS"] !== "1") {
  log("tests: skipped on Windows (typecheck only); set ORCH_DEPLOY_LOCAL_TESTS=1 to run them");
  return;
}
const testEnv = { ORCH_TEST_FILE_CAP: process.env["ORCH_TEST_FILE_CAP"] ?? "180" };
const ts = testOverride ? sh(testOverride, CHECKOUT, testEnv) : exec([BUN, "skills/orch/tests/run.ts"], CHECKOUT, testEnv);
if (ts.code !== 0) {
  // Name the files that failed or timed out: the last summary line alone can read "0 failed" when a file hit its time cap.
  const bad = ts.out.split("\n").filter((l) => /^=== .* (TIMEOUT|FAILED|LEAK)/.test(l)).map((l) => l.replace(/^=== | ===$/g, ""));
  restoreAndFail(`tests failed: ${[...bad, tailLines(ts.out, 1)].filter(Boolean).join("; ")}`, "failed");
}
}

function checksSummary(plan: CheckPlan, retried: string[]): Record<string, unknown> {
  return { host: plan.host, waited: plan.waited, ignored: plan.ignored, failed: plan.failed, pending: plan.pending, retried };
}

/** Pending checks: record "waiting for <names>" when it changed, give up after the timeout, else exit 0 (the watchdog retries). */
function waitOrGiveUp(w: Waiting, detail: string, names: string[]): never {
  const limitMs = process.env["ORCH_DEPLOY_PENDING_TIMEOUT_MS"] ? Number(process.env["ORCH_DEPLOY_PENDING_TIMEOUT_MS"]) : gateConfig().pending_timeout_minutes * 60_000;
  const waited = Date.now() - Date.parse(w.since);
  const list = names.join(", ") || detail;
  if (waited > limitMs) {
    if (w.timed_out) {
      unlock();
      process.exit(0);
    }
    writeWaiting({ ...w, timed_out: true });
    fail(`gave up waiting for GitHub checks after ${Math.round(limitMs / 60_000)} minutes: still waiting for ${list}`, "not run");
  }
  mkdirSync(DIR, { recursive: true });
  if (w.last !== detail) {
    history({ ok: false, state: "waiting", sha: attempted, waiting: `waiting for ${list}`, tests: "not run" });
    writeWaiting({ ...w, last: detail });
  } else writeWaiting(w);
  log(`waiting for GitHub checks on ${target.slice(0, 7)}: ${detail}`);
  unlock();
  process.exit(0);
}

type Gate = { state: "success" | "pending" | "failure" | "none"; detail: string; plan: CheckPlan | null; retried: string[] };

function parseRuns(text: string): CheckRun[] | null {
  if (!text.startsWith("[")) return null;
  try {
    return (JSON.parse(text) as CheckRun[]).map((r) => ({ name: r.name, status: r.status, conclusion: r.conclusion ?? "", ...(r.id ? { id: String(r.id) } : {}) }));
  } catch {
    return null;
  }
}

/**
 * The GitHub token the service gives `ghx`. A service account (LocalSystem on Windows) has no `ghx` login, so the gate
 * query failed with "check query failed". A token already in the environment wins, then the sandbox token file.
 */
function ghEnv(): Record<string, string | undefined> {
  if (process.env["GH_TOKEN"] || process.env["GITHUB_TOKEN"]) return {};
  const file = process.env["ORCH_SANDBOX_GITHUB_TOKEN_FILE"]?.trim() || join(homedir(), ".agent-sandbox", "secrets", "github-token");
  try {
    const token = readFileSync(file, "utf8").trim();
    return token === "" ? {} : { GH_TOKEN: token, GITHUB_TOKEN: token };
  } catch {
    return {};
  }
}
/** success when every check of this host's OS passed, pending while any runs or none exist yet, failure otherwise. */
function githubChecks(commit: string, already: string[]): Gate {
  const cmd = process.env["ORCH_DEPLOY_CHECKS_CMD"];
  let slug: string | undefined;
  let runs: CheckRun[] | null = null;
  if (cmd) {
    const r = sh(`${cmd} ${commit}`, REPO);
    const text = r.out.trim();
    runs = parseRuns(text);
    if (runs === null) {
      const word = text.split(/\s+/)[0] ?? "";
      return { state: word === "success" || word === "failure" ? word : "pending", detail: text, plan: null, retried: [] };
    }
  } else {
    const url = git(REPO, "remote", "get-url", "origin").out.trim();
    slug = url.replace(/\.git$/, "").match(/github\.com[:/]([^/]+\/[^/]+)$/)?.[1];
    if (!slug) return { state: "failure", detail: `origin is not a GitHub repo: ${url}`, plan: null, retried: [] };
    const r = run(["ghx", "api", `repos/${slug}/commits/${commit}/check-runs?per_page=100`, "--jq", '[.check_runs[] | {name, status, conclusion: (.conclusion // ""), id: (.id | tostring)}]'], { cwd: REPO, env: ghEnv() });
    if (r.code !== 0) return { state: "pending", detail: `check query failed: ${r.out.trim().slice(-200)}`, plan: null, retried: [] };
    runs = parseRuns(r.out.trim());
    if (runs === null) return { state: "pending", detail: "check query returned no list", plan: null, retried: [] };
  }
  if (runs.length === 0) return { state: "pending", detail: "no check runs yet", plan: null, retried: [] };
  const cfg = gateConfig();
  const g = evaluateGate(runs, process.env["ORCH_DEPLOY_HOST_OS"] ? (process.env["ORCH_DEPLOY_HOST_OS"] as ReturnType<typeof hostOs>) : hostOs(), cfg, {
    log: (r) => {
      const c = process.env["ORCH_DEPLOY_LOG_CMD"];
      if (c) return sh(`${c} ${r.id ?? ""}`, REPO).out;
      return slug && r.id ? run(["ghx", "api", `repos/${slug}/actions/jobs/${r.id}/logs`], { cwd: REPO, env: ghEnv() }).out : "";
    },
    rerun: (r) => {
      const c = process.env["ORCH_DEPLOY_RERUN_CMD"];
      if (c) return sh(`${c} ${r.id ?? ""}`, REPO).code === 0;
      return !!slug && !!r.id && run(["ghx", "api", "-X", "POST", `repos/${slug}/actions/jobs/${r.id}/rerun`], { cwd: REPO, env: ghEnv() }).code === 0;
    },
  }, already);
  return { state: g.state, detail: g.detail, plan: g.plan, retried: g.retried };
}

// 4. switch the service
const rs = restart();
const where = rs.code === 0 ? serviceRoot() : null;
if (where !== null && resolve(where) !== resolve(CHECKOUT)) {
  if (prev) {
    git(CHECKOUT, "checkout", "--detach", "-f", "-q", prev.sha);
    restart();
  }
  fail(`service runs from ${where}, expected ${CHECKOUT}`, "passed");
}
if (rs.code !== 0 || !(await healthy(target))) {
  if (prev) {
    git(CHECKOUT, "checkout", "--detach", "-f", "-q", prev.sha);
    restart();
  }
  fail(`service did not report ${target.slice(0, 7)} after restart${prev ? `; rolled back to ${prev.sha.slice(0, 7)}` : ""}`, "passed");
}
const cur: DeployCurrent = { sha: target, ref, deployed_at: new Date().toISOString(), tests: skipped ? `passed locally; ${SKIPPED_NOTE}` : gate.state === "success" ? "github checks green" : "passed" };
writeFileSync(join(DIR, "current.json"), JSON.stringify(cur, null, 2) + "\n");
try { unlinkSync(WAITING); } catch {}
history({ ok: true, sha: target, tests: "passed", ...(skipped ? { skipped_checks: SKIPPED_NOTE, skipped_detail: gate.detail } : {}) });
log(`deployed ${target.slice(0, 7)} (${ref})`);
try { log(`notice: ${announceDeploy(HOME, CHECKOUT, join(CHECKOUT, "skills/orch/scripts/dispatch.ts"), target, prev?.sha ?? null, DIR)}`); } catch {}
unlock();
process.exit(0);

/** A failed check leaves the checkout on the previous sha so it never holds the rejected one. */
function restoreAndFail(reason: string, tests: string): never {
  if (prev) git(CHECKOUT, "checkout", "--detach", "-f", "-q", prev.sha);
  return fail(reason, tests);
}
