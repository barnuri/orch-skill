// Requirement lifecycle beyond the ledger: independent verification and gap nodes.
//   implemented -> `req verify` creates a verifier node (never the implementer, never its profile) -> verifying
//   verifying   -> the verifier's `req verdict pass` closes it (done); `fail --gap "..."` reopens it and creates a gap node per gap
// `advanceRequirements` is the deterministic supervisor step: it moves every requirement as far as the facts allow.
import { pendingEntries } from "../delivery/merge-gate.ts";
import { join } from "node:path";
import { orchHome, paths } from "../state/home.ts";
import { loadRun, type RunState } from "../state/store.ts";
import { loadProfilesDoc } from "../state/settings.ts";
import { effectiveHarness, profileRunnable } from "../adapters/routing.ts";
import { loadQueue } from "../delivery/queue.ts";
import { acquireLock } from "../state/lock.ts";
import { errLine, resolveRun } from "./node.ts";
import { independenceProblem, loadLedger, reqEvidence, reqLink, reqStatus, REQ_OK, type Req } from "./req.ts";

const BIN = join(import.meta.dir, "..", "..", "scripts", "dispatch.ts");
const safe = (s: string): string => s.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 50);
export const verifierNodeId = (reqId: string): string => `verify-${safe(reqId)}`;

// Orch dispatches these itself, often from the service: ORCH_AUTO_DISPATCH makes the job run in the node's, its relatives' or the run's repo, never this process's cwd.
// `repo` is the requirement's own repo (`req add --repo`); when set, the job runs there (ORCH_DISPATCH_REPO), else the hint/run repo applies.
async function cli(home: string, args: string[], repoHint: string[] = [], repo = ""): Promise<{ rc: number; out: string }> {
  const env: Record<string, string | undefined> = { ...process.env, HARNESS_ORCH_HOME: home, ORCH_AUTO_DISPATCH: "1", ORCH_DISPATCH_REPO_HINT: repoHint.join(",") };
  if (repo) env.ORCH_DISPATCH_REPO = repo;
  else delete env.ORCH_DISPATCH_REPO;
  const p = Bun.spawn([process.execPath, BIN, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", env });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { rc: await p.exited, out: out + err };
}

/** A profile for the verifier: enabled, allowed for runs, and not any implementer's profile; another harness first. */
export async function pickVerifierProfile(home: string, run: RunState, r: Req, wanted = ""): Promise<string> {
  const used = new Set((r.implemented_by ?? []).map((id) => String((run.nodes as any[]).find((n) => n.id === id)?.profile ?? "")).filter(Boolean));
  if (wanted) return used.has(wanted) ? "" : wanted;
  const doc = (await loadProfilesDoc(home)) as any;
  const harnessOf = (p: any) => effectiveHarness(doc, p);
  const usedHarness = new Set([...used].map((p) => (doc.profiles?.[p] ? harnessOf(doc.profiles[p]) : "")));
  const candidates = Object.entries<any>(doc.profiles ?? {})
    .filter(([name, p]) => profileRunnable(doc, name) && (p.usage ?? ["runs"]).includes("runs") && !used.has(name))
    .sort((a, b) => Number(usedHarness.has(harnessOf(a[1]))) - Number(usedHarness.has(harnessOf(b[1]))) || Number(b[1].priority ?? 0) - Number(a[1].priority ?? 0));
  return candidates[0]?.[0] ?? "";
}

export function verifierPrompt(runId: string, r: Req, handoffs: string[], verifier: string): string {
  return [
    `You verify requirement ${r.id} of run ${runId}: "${r.text}".`,
    `You did not implement it and must not trust the implementer's own claims. Check it yourself.`,
    r.evidence.length ? `Evidence the implementers gave:\n${r.evidence.map((e) => `- ${e.note}${e.test ? ` (test: ${e.test})` : ""}${e.file ? ` (file: ${e.file})` : ""}`).join("\n")}` : "",
    handoffs.length ? `Implementer handoffs to read:\n${handoffs.map((h) => `- ${h}`).join("\n")}` : "",
    `Check against origin/master in a clean worktree: git fetch, then git worktree add <tmp> origin/master, and run the tests there. Never check the deploy checkout (~/.harness-orch/deploy/orch-skill) or the implementer's worktree: they can hold uncommitted or stale files.`,
    `Do: read the handoffs, inspect the changed code or UI, run the stated tests, and look for what is missing or only half done.`,
    `Then record your verdict:`,
    `- Everything is met: dispatch.ts req verdict ${runId} ${r.id} pass --node ${verifier} --note "<what you checked>" --test "<test command you ran>" [--test "<another>"]`,
    `  Give every test command you ran with --test, run from the repo root: delivery re-runs exactly these before it commits, and refuses a requirement without one.`,
    `- Something is missing: dispatch.ts req verdict ${runId} ${r.id} fail --node ${verifier} --gap "<missing piece 1>" --gap "<missing piece 2>"`,
    `Each gap becomes a new implementation node. Write handoff.md into $ORCH_NODE_OUT and record your node result with dispatch.ts node result (full only when you passed it).`,
  ].filter(Boolean).join("\n\n");
}

/** `node add` needs --after or --parallel: depend on the implementers that exist in the run, else run parallel. */
export function afterArgs(run: any, implementers: string[]): string[] {
  const have = new Set((run.nodes as any[]).map((n) => n.id));
  const deps = implementers.filter((n) => have.has(n));
  return deps.length ? ["--after", deps.join(",")] : ["--parallel"];
}

/** Keys of delivery entries (queued or blocked) of this requirement's nodes: its change is not published yet. "" when none. */
export function awaitingPublication(home: string, runId: string, r: Req): string {
  const mine = new Set([...(r.nodes ?? []), ...(r.implemented_by ?? [])]);
  try { return pendingEntries(home, runId).filter((e) => mine.has(e.node)).map((e) => `${e.run}/${e.node}`).join(", "); }
  catch { return "delivery queue unreadable"; } // fail closed
}

/** `req verify <run> <req> [--profile P]`: create the verifier node and move the requirement to verifying. */
export async function reqVerify(args: string[]): Promise<number> {
  const home = orchHome();
  const p0 = args.filter((a) => !a.startsWith("--"));
  const rid = p0[0] ? await resolveRun(home, p0[0]) : null;
  if (!rid || !p0[1]) return reqVerifyLocked(args);
  // Per-requirement cross-process exclusion. Distinct from the short `req-<run>` ledger lock that reqStatus takes inside, so no nesting.
  const lock = await acquireLock(home, `req-verify-${rid}-${safe(p0[1])}`, 600, 50);
  if (!lock) return (errLine(`req verify: ${p0[1]} is being verified by another process; try again`), 3);
  try {
    return await reqVerifyLocked(args);
  } finally {
    await lock.release();
  }
}

async function reqVerifyLocked(args: string[]): Promise<number> {
  const home = orchHome();
  const pos = args.filter((a) => !a.startsWith("--"));
  const pi = args.indexOf("--profile");
  const wanted = pi >= 0 ? (args[pi + 1] ?? "") : "";
  const runId = pos[0] ? await resolveRun(home, pos[0]) : null;
  const id = pos[1];
  if (!runId || !id) return (errLine("usage: dispatch.ts req verify <run-id> <req-id> [--profile P]"), 2);
  const run = await loadRun(home, runId);
  const r = (await loadLedger(home, runId)).requirements.find((x) => x.id === id);
  if (!run || !r) return (errLine(`req ${id}: not in run ${runId}`), 2);
  if (r.status !== "implemented") return (errLine(`req verify: ${id} is ${r.status}; only an implemented requirement is verified (dispatch.ts req status ${runId} ${id} implemented)`), 2);
  // F29: a change still waiting for publication is not missing and cannot be checked against master yet.
  const waiting = awaitingPublication(home, runId, r);
  if (waiting) return (errLine(`req verify: ${id} waits for publication of ${waiting}; no verifier before it lands`), 3);
  const profile = await pickVerifierProfile(home, run, r, wanted);
  if (!profile) return (errLine(`req verify: no profile differs from the implementers' ${(r.implemented_by ?? []).join(", ")}; pass --profile`), 2);
  // A finished verifier from an earlier round holds an old verdict: each round gets a fresh node.
  const ids = new Set((run.nodes as any[]).map((n) => n.id));
  let node = verifierNodeId(id);
  for (let k = 2; ids.has(node) && (run.nodes as any[]).find((n) => n.id === node)?.status !== "waiting"; k++) node = `${verifierNodeId(id)}-${k}`;
  const handoffs = (r.implemented_by ?? []).map((n) => join(paths.runOutDir(home, runId, n), "handoff.md"));
  if (!ids.has(node)) {
    const add = await cli(home, ["node", "add", runId, node, `Verify ${id}: ${r.text}`.slice(0, 120), "--profile", profile, "--role", "validation", ...afterArgs(run, r.implemented_by ?? []), "--acceptance", `requirement ${id} verified by someone other than its implementer`]);
    if (add.rc !== 0) return (errLine(`req verify: node add failed: ${add.out.trim()}`), 2);
  }
  const st = await reqStatus([runId, id, "verifying", "--verifier", node]);
  if (st !== 0) return st;
  const dispatch = await cli(home, ["node", "dispatch", runId, node, "--force", "--profile", profile, verifierPrompt(runId, r, handoffs, node)], r.implemented_by ?? [], r.repo ?? "");
  if (dispatch.rc !== 0) {
    // F33: a failed launch is a retryable failure; the requirement goes back to implemented so the next pass launches one verifier.
    const reason = dispatch.out.trim().split("\n").pop() ?? "";
    await reqStatus([runId, id, "implemented", "--reason", `verifier launch failed: ${reason}`.slice(0, 200)]);
    errLine(`req verify: ${id}: dispatch of ${node} failed: ${reason}`);
    return 1;
  }
  process.stdout.write(`${id} verifying by ${node} (${profile})\n`);
  return 0;
}

/** Creates one implementation node per gap, links it to the requirement, and returns the node ids. */
export async function createRequirementGaps(home: string, runId: string, r: Req, gaps: string[]): Promise<string[]> {
  const run = await loadRun(home, runId);
  const existing = new Set((run?.nodes as any[] | undefined)?.map((n) => n.id) ?? []);
  const made: string[] = [];
  let n = 1;
  for (const gap of gaps) {
    let id = `gap-${safe(r.id)}-${n}`;
    while (existing.has(id)) id = `gap-${safe(r.id)}-${++n}`;
    existing.add(id);
    const add = await cli(home, ["node", "add", runId, id, `Fix gap in ${r.id}: ${gap}`.slice(0, 120), "--role", "implementation", ...afterArgs((run ?? { nodes: [] }) as any, r.implemented_by ?? [])]);
    if (add.rc !== 0) continue;
    await reqLink([runId, r.id, "--node", id]);
    if (r.repo) {
      const { mutateRun } = await import("./node.ts");
      await mutateRun(home, runId, (run: any) => {
        const node = run.nodes.find((n: any) => n.id === id);
        if (node) node.repo = r.repo;
      });
    }
    const { AGENT_RULES_LINE } = await import("./gaps.ts");
    // An explicit builder profile: the default profile's Smart Auto alias made gap nodes die in seconds on an invalid model.
    const { builderProfile, gapDispatchArgs } = await import("./idle-autopilot.ts");
    const profile = builderProfile((run ?? {}) as any, (await loadProfilesDoc(home)) as any, r.implemented_by ?? []);
    await cli(home, gapDispatchArgs(runId, id, profile, `${AGENT_RULES_LINE}Requirement ${r.id} ("${r.text}") was checked by an independent verifier, who found this gap: ${gap}\nClose exactly this gap in this repository, prove it with a test or evidence, write handoff.md into $ORCH_NODE_OUT, then record a result. Do not verify your own work as final: a different node verifies ${r.id} again.`), r.nodes ?? [], r.repo ?? "");
    made.push(id);
  }
  return made;
}

const closeChains = new Map<string, Promise<unknown>>();

/** One verdict or close step per requirement: the pid lock lets two callers of one process both pass, so they queue here first. */
function withCloseLock<T>(home: string, runId: string, reqId: string, fn: () => Promise<T>, busy: () => T): Promise<T> {
  const name = `req-close-${runId}-${safe(reqId)}`;
  const key = `${home}\0${name}`;
  const next = (closeChains.get(key) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const lock = await acquireLock(home, name, 600, 50);
    if (!lock) return busy();
    try {
      return await fn();
    } finally {
      await lock.release();
    }
  });
  closeChains.set(key, next);
  return next;
}

/** `req verdict <run> <req> pass|fail --node <verifier> [--note T] [--gap T ...]`: only the requirement's verifier may call it. */
export async function reqVerdict(args: string[]): Promise<number> {
  const home = orchHome();
  const pos: string[] = [];
  const gaps: string[] = [];
  const tests: string[] = [];
  let node = "";
  let note = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--node") node = args[++i] ?? "";
    else if (a === "--note") note = args[++i] ?? "";
    else if (a === "--gap") gaps.push(args[++i] ?? "");
    else if (a === "--test") tests.push(args[++i] ?? "");
    else if (a.startsWith("--")) return (errLine(`req verdict: unknown argument ${a}`), 2);
    else pos.push(a);
  }
  const runId = pos[0] ? await resolveRun(home, pos[0]) : null;
  const [, id, verdict] = pos;
  if (!runId || !id || (verdict !== "pass" && verdict !== "fail") || !node) return (errLine('usage: dispatch.ts req verdict <run-id> <req-id> pass|fail --node <verifier> [--note T] [--test "<cmd>" ...] [--gap "<missing>" ...]'), 2);
  const run = await loadRun(home, runId);
  const r = (await loadLedger(home, runId)).requirements.find((x) => x.id === id);
  if (!run || !r) return (errLine(`req ${id}: not in run ${runId}`), 2);
  if (r.status !== "verifying" || r.verifier !== node) return (errLine(`req verdict: ${id} is ${r.status}, verifier ${r.verifier ?? "none"}; only its verifier ${r.verifier ?? ""} may give a verdict while it is verifying`), 2);
  const why = independenceProblem(run, r, node);
  if (why) return (errLine(`req verdict: ${why}`), 2);
  const text = note || (verdict === "pass" ? "verified" : `gaps: ${gaps.join("; ") || "unspecified"}`);
  if (tests.some((t) => !t.trim())) return (errLine("req verdict: --test needs a command"), 2);
  if ((await reqEvidence([runId, id, "--note", `verifier ${node} ${verdict}: ${text}`])) !== 0) return 2;
  // The verifier's test commands become the delivery evidence: delivery re-runs them before it commits.
  for (const t of tests) if ((await reqEvidence([runId, id, "--note", `verifier ${node} ran: ${t}`, "--test", t])) !== 0) return 2;
  if (verdict === "pass") {
    // F39: the pass is provisional. The requirement closes in advanceRequirements, once the verifier node is done and the log check has not downgraded it.
    const v = (run.nodes as any[]).find((x) => x.id === node);
    if (v?.status === "done" && v.result?.verdict === "full" && !v.result?.downgraded_from) return closeVerified(home, runId, id, node);
    process.stdout.write(`${id}: pass recorded, provisional until ${node} finishes and its log check settles\n`);
    return 0;
  }
  return withCloseLock(home, runId, id, async () => {
    const cur = (await loadLedger(home, runId)).requirements.find((x) => x.id === id);
    if (cur?.status !== "verifying" || cur.verifier !== node) return 0;
    const rc = await reqStatus([runId, id, "in_progress", "--reason", `verifier ${node} found gaps`]);
    if (rc !== 0) return rc;
    const made = await createRequirementGaps(home, runId, r, gaps.length ? gaps : [text]);
    process.stdout.write(`${id}: gap nodes ${made.join(", ") || "none created"}\n`);
    return 0;
  }, () => (errLine(`req ${id}: close in progress elsewhere`), 3));
}

async function closeVerified(home: string, runId: string, id: string, node: string): Promise<number> {
  return withCloseLock(home, runId, id, async () => {
    // Reread inside the lock: a concurrent advance may already have closed it and queued delivery.
    const cur = (await loadLedger(home, runId)).requirements.find((x) => x.id === id);
    if (!cur || cur.status !== "verifying" || cur.verifier !== node) return 0;
    return closeVerifiedInner(home, runId, id, node);
  }, () => (errLine(`req ${id}: close in progress elsewhere`), 3));
}

async function closeVerifiedInner(home: string, runId: string, id: string, node: string): Promise<number> {
  const rc = await reqStatus([runId, id, "done", "--force", "--reason", `independent verifier ${node} passed it`]);
  if (rc === 0) {
    await markNotForced(home, runId, id);
    await queueDelivery(home, runId, id);
  }
  return rc;
}

// A verified requirement goes to the delivery queue (`delivery run` commits or opens a PR). Never fails the verdict, but a
// refused entry (no test commands, no files) is loud: a stderr line and a ledger note, never a silent empty entry.
async function queueDelivery(home: string, runId: string, id: string): Promise<string[]> {
  try {
    const { enqueueVerifiedReqReport } = await import("../delivery/req-delivery.ts");
    const rep = await enqueueVerifiedReqReport(home, runId, id);
    if (rep.added.length) await reqEvidence([runId, id, "--note", `delivery queued: ${rep.added.join(", ")}`]);
    for (const f of rep.refused) {
      errLine(`${id}: delivery not queued: ${f.key}: ${f.reason}`);
      await reqEvidence([runId, id, "--note", `delivery not queued: ${f.key}: ${f.reason}`]);
    }
    return rep.added;
  } catch {
    return [];
  }
}

// The verifier's own pass is the independent check, so the close is not a person's override.
async function markNotForced(home: string, runId: string, id: string): Promise<void> {
  const { acquireLock } = await import("../state/lock.ts");
  const { reqFile } = await import("./req.ts");
  const { writeJsonAtomic } = await import("../state/store.ts");
  const lock = await acquireLock(home, `req-${runId}`, 400, 50);
  if (!lock) return;
  try {
    const l = await loadLedger(home, runId);
    const r = l.requirements.find((x) => x.id === id);
    if (r) { r.forced = null; await writeJsonAtomic(reqFile(home, runId), l); }
  } finally {
    await lock.release();
  }
}

const FENCE = "verify-fence ";

/** Identity of the finished implementation behind a requirement: linked node ids with finish time and verdict. */
export function implementationFingerprint(nodes: any[], r: { nodes: string[] }): string {
  return r.nodes.map((id) => { const n = nodes.find((x) => x.id === id); return `${id}|${n?.finished_at ?? n?.updated ?? ""}|${n?.result?.verdict ?? ""}`; }).sort().join(";");
}

/** True when the last failed or partial verdict judged exactly this implementation: no automatic re-verification. */
export function verifierFenced(nodes: any[], r: { nodes: string[]; evidence?: any[] }): boolean {
  const last = [...(r.evidence ?? [])].reverse().map((e) => String(e.note ?? "")).find((n) => n.startsWith(FENCE));
  return !!last && last === FENCE + implementationFingerprint(nodes, r);
}

/** Supervisor step. Moves requirements along: finished work -> implemented -> verifier node -> done or gaps. Returns what it did. */
export async function advanceRequirements(home: string, runId: string): Promise<string[]> {
  const did: string[] = [];
  const run = await loadRun(home, runId);
  if (!run) return did;
  // A gap node whose dispatch died in under 60 s (bad model, missing binary) is covered by the requirement's verifier, not left in error.
  const { fastFailedGapNodes } = await import("../runs/idle-autopilot.ts");
  for (const c of fastFailedGapNodes(run.nodes as any, (await loadLedger(home, runId)).requirements as any)) {
    if ((await cli(home, ["node", "update", runId, c.node, "--status", "covered", "--by", c.by])).rc === 0) did.push(`${c.node} covered by ${c.by}`);
  }
  for (const r of (await loadLedger(home, runId)).requirements) {
    if (REQ_OK.includes(r.status)) continue;
    const linked = r.nodes.map((n) => (run.nodes as any[]).find((x) => x.id === n));
    if ((r.status === "open" || r.status === "in_progress") && linked.length > 0 && linked.every((n) => n && n.status === "done" && n.result?.verdict === "full") && !verifierFenced(run.nodes as any[], r)) {
      if ((await reqEvidence([runId, r.id, "--note", `nodes ${r.nodes.join(", ")} done with a full result`])) === 0 && (await reqStatus([runId, r.id, "implemented"])) === 0) did.push(`${r.id} implemented`);
    }
    const now = (await loadLedger(home, runId)).requirements.find((x) => x.id === r.id)!;
    if (now.status === "implemented") {
      if ((await reqVerify([runId, r.id])) === 0) did.push(`${r.id} verifying`);
    } else if (now.status === "verifying") {
      const v = (run.nodes as any[]).find((x) => x.id === now.verifier);
      if (!v || v.status === "error" || v.status === "skipped" || v.status === "stopped") {
        // A dead verifier is replaced: back to implemented, so the next pass creates a fresh one.
        await reqStatus([runId, r.id, "implemented"]);
        did.push(`${r.id} verifier lost`);
      } else if (v.status === "done" && v.result?.verdict === "full" && v.result?.downgraded_from) {
        // Log check downgraded it: stays verifying (visible, unresolved), nothing queued.
      } else if (v.status === "done" && v.result?.verdict === "full") {
        await withCloseLock(home, runId, r.id, async () => {
          const cur = (await loadLedger(home, runId)).requirements.find((x) => x.id === r.id);
          if (cur?.status === "verifying" && (await reqStatus([runId, r.id, "done"])) === 0) {
            did.push(`${r.id} done`);
            const q = await queueDelivery(home, runId, r.id);
            if (q.length) did.push(`${r.id} delivery queued`);
          }
        }, () => undefined);
      } else if (v.status === "done") {
        // One caller turns this verdict into gap work: reread under the lock that the pass path also takes.
        await withCloseLock(home, runId, r.id, async () => {
          const cur = (await loadLedger(home, runId)).requirements.find((x) => x.id === r.id);
          if (cur?.status !== "verifying" || cur.verifier !== v.id) return;
          const gaps = String(v.result?.follow_up ?? "").trim();
          await reqEvidence([runId, r.id, "--note", `verifier ${v.id} finished ${v.result?.verdict ?? "without a verdict"}: ${gaps || "no detail"}`]);
          await reqStatus([runId, r.id, "in_progress", "--reason", `verifier ${v.id} did not pass it`]);
          const made = await createRequirementGaps(home, runId, now, [gaps && gaps.toLowerCase() !== "none" ? gaps : `verifier ${v.id} did not pass ${r.id}: read ${join(paths.runOutDir(home, runId, v.id), "handoff.md")}`]);
          const fresh = await loadRun(home, runId);
          const after = (await loadLedger(home, runId)).requirements.find((x) => x.id === r.id);
          if (fresh && after) await reqEvidence([runId, r.id, "--note", FENCE + implementationFingerprint(fresh.nodes as any[], after)]);
          did.push(`${r.id} gaps ${made.join(",")}`);
        }, () => undefined);
      }
    }
  }
  return did;
}
