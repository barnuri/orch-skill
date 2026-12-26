// `orch run status <run-id> [--json] [--fresh]`. Ported from cmd_run_status (lib/runs/visibility.sh).
// Owner lines come from the read-only owner check (commands/owners.ts, apply=false).
import { currentRunResolve } from "../state/current-run.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadRun } from "../state/store.ts";
import { paths, orchHome } from "../state/home.ts";
import { activityRows, staleMinutes, staleNodes, isoToEpoch } from "../state/timing.ts";
import { resultText } from "../runs/node.ts";
import { nodeProgress } from "../../../../src/shared/node-progress.ts";
import { ownerReportLines, ownersVerifyRun } from "./owners.ts";
import { loadRunProjection, type RunProjection } from "../runs/projection.ts";

// CLI handler: writes stdout/stderr and returns the exit code.
export async function runStatusCommand(args: string[]): Promise<number> {
  const r = await runStatusText(orchHome(), args);
  if (r.out) process.stdout.write(r.out);
  if (r.err) process.stderr.write(r.err);
  if (r.code === 0 && !args.includes("--json") && args[0]) {
    const run = await loadRun(orchHome(), (await resolveRunId(args[0])) ?? args[0]);
    if (run?.paused === true) process.stdout.write("paused: true\n");
    if (run?.stopped === true) process.stdout.write("stopped: true\n");
  }
  return r.code;
}

async function resolveRunId(arg: string): Promise<string | null> {
  try { return await currentRunResolve(orchHome(), arg); } catch { return null; }
}

export const RUN_STATUS_USAGE = "usage: dispatch.ts run status <run-id> [--json] [--fresh]";

// A node is satisfied (its work is handled) when it is done or skipped, or covered by a replacement that is done.
export function nodeSatisfied(run: any, n: any): boolean {
  if (n.status === "done" || n.status === "skipped") return true;
  if (n.status !== "covered") return false;
  const ref = String(n.covered_by ?? "");
  const target = ref.includes("/") ? ref.slice(ref.lastIndexOf("/") + 1) : ref;
  return (run.nodes ?? []).some((m: any) => m.id === target && m.status === "done");
}

// Completion needs more than satisfied: an unverified done node (no or stale handoff, contradicted claim) does not count,
// and `reviewed` does not clear it. Readiness of downstream nodes still uses nodeSatisfied.
export function nodeComplete(run: any, n: any): boolean {
  return nodeSatisfied(run, n) && !(n.status === "done" && n.unverified === true);
}

// The `node_ready` rule (lib/core/config.sh NODE_READY_JQ_DEF).
export function nodeReady(run: any, x: any): boolean {
  if (x.status !== "waiting") return false;
  if (((x.needs_user ?? "") as string) !== "") return false;
  if (((x.hold ?? "") as string) !== "" || x.temp_hold) return false;
  for (const [src, dst] of run.edges ?? []) {
    if (dst !== x.id) continue;
    const s = (run.nodes ?? []).find((n: any) => n.id === src);
    if (s && !nodeSatisfied(run, s)) return false;
  }
  if (x.after_all ?? false) {
    for (const n of run.nodes ?? []) {
      if (n.id === x.id || (n.after_all ?? false)) continue;
      if (!nodeSatisfied(run, n)) return false;
    }
  }
  return true;
}

// jq `age` filter: null -> "?", else seconds / minutes / hours+minutes.
export function age(s: number | null): string {
  if (s === null) return "?";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
}

// jq `//`: null, false and missing fall through.
const alt = (v: any, d: any) => (v === null || v === undefined || v === false ? d : v);

// run_link: <home>/serve/port when set, else the default port 6724 (serve.sh SERVE_DEFAULT_PORT).
async function servePort(home: string): Promise<string> {
  const text = await readFile(join(home, "serve", "port"), "utf8").catch(() => "");
  return text.trim() === "" ? "6724" : text.trim();
}

export async function runStatusText(home: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  let runId = "";
  let json = false;
  let fresh = false;
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a === "--fresh") fresh = true;
    else if (!runId && !a.startsWith("--")) runId = a;
    else return { code: 2, out: "", err: `run status: unknown argument ${a}\n` };
  }
  if (!runId) return { code: 2, out: "", err: RUN_STATUS_USAGE + "\n" };
  const readIso = new Date().toISOString().replace(/\.\d+Z$/, "Z"); // when state.json is read
  const run = await loadRun(home, runId);
  if (!run) return { code: 2, out: "", err: `run ${runId}: unknown run\n` };

  const rows = await activityRows(home, runId, run);
  const now = Math.floor(Date.now() / 1000); // sampled after the walk
  const nowIso = readIso;
  const stale = new Set(staleNodes(rows, await staleMinutes(home), now));
  const byId = new Map(rows.map((r) => [r.id, r]));

  const running = (run.nodes ?? [])
    .filter((n: any) => n.status === "running")
    .map((n: any) => {
      const r = byId.get(n.id)!;
      const ownerRaw = r.owner;
      const started = isoToEpoch(r.started);
      return {
        id: r.id,
        owner: ownerRaw === "-" ? null : ownerRaw,
        job_id: alt(n.job_id, null),
        owner_state: alt(n.owner_state, null),
        owner_reason: alt(n.owner_reason, null),
        age_s: r.started === "-" || started === null ? null : Math.max(0, now - started),
        last_activity_s: r.last === null ? null : Math.max(0, now - r.last),
        stale: stale.has(r.id),
        note: alt(n.notes?.[n.notes.length - 1]?.text, null),
        progress: alt(n.progress, null),
      };
    });

  const progress = nodeProgress(run.nodes ?? []);
  const summary = {
    run_id: alt(run.run_id, null),
    title: alt(run.title, null),
    status: alt(run.status, null),
    force_finish_reason: alt((run as any).force_finish_reason, null),
    covered_by: alt((run as any).covered_by, null),
    covered_nodes: alt((run as any).covered_nodes, null),
    ...progress,
    running,
    ready: (run.nodes ?? []).filter((n: any) => n.status === "waiting" && nodeReady(run, n)).map((n: any) => n.id),
    results: (run.nodes ?? []).filter((n: any) => n.result).map((n: any) => ({ id: n.id, verdict: n.result.verdict, summary: n.result.summary ?? "", follow_up: n.result.follow_up ?? "" })),
    errors: (run.nodes ?? []).filter((n: any) => n.status === "error").map((n: any) => ({ id: n.id, error: alt(n.error, null) })),
    questions: (run.nodes ?? []).filter((n: any) => ((n.needs_user ?? "") as string) !== "").map((n: any) => ({ id: n.id, question: String(n.needs_user) })),
    link: `http://127.0.0.1:${await servePort(home)}/#/run/${runId}`,
    owner_events: ownerReportLines(await ownersVerifyRun(home, runId, false)),
    projection: await loadRunProjection(home, runId),
  };

  const freshLine = fresh ? freshLineOf(run, runId, nowIso, home) : "";
  if (json) {
    if (fresh) return { code: 0, out: JSON.stringify({ ...summary, fresh: freshLine }) + "\n", err: "" };
    return { code: 0, out: JSON.stringify(summary, null, 2) + "\n", err: "" };
  }

  const ageStr = (v: number | null) => age(v);
  const lines: string[] = [];
  if (fresh) lines.push(freshLine);
  lines.push(`${String(summary.title)} [${String(summary.status)}] ${summary.handled}/${summary.total}`);
  if (summary.covered_by !== null) lines.push(`covered by ${String(summary.covered_by)}: ${(summary.covered_nodes ?? []).length} node(s) carried${(run as any).covered_note ? ` (${String((run as any).covered_note)})` : ""}`);
  if (summary.force_finish_reason !== null) lines.push(`forced finish: ${String(summary.force_finish_reason)}`);
  for (const r of running) {
    let line = `running ${r.id}: ${ageStr(r.age_s)} in, last activity ${ageStr(r.last_activity_s)} ago`;
    if (r.progress !== null) line += `, ${r.progress}`;
    if (r.note !== null) line += `, "${r.note}"`;
    if (r.stale) line += " [STALE]";
    if (r.owner_state !== null) line += ` [owner_state: ${String(r.owner_state)}${r.owner_reason !== null ? `, owner_reason: ${String(r.owner_reason)}` : ""}]`;
    else if (r.owner === null && r.job_id === null) line += " [UNOWNED: nothing is recorded as doing the work]";
    else if (r.job_id === null) line += " [owner not checked]";
    lines.push(line);
  }
  for (const n of (run.nodes ?? []).filter((x: any) => x.result)) lines.push(`result ${n.id}: ${resultText(n, 200)}`);
  if (summary.ready.length > 0) lines.push("ready: " + summary.ready.join(","));
  for (const e of summary.errors) lines.push(`error ${e.id}: ${String(alt(e.error, "unknown"))}`);
  for (const q of summary.questions) lines.push(`question ${q.id}: ${q.question}`);
  if (summary.projection) lines.push(...projectionLines(summary.projection));
  lines.push(...summary.owner_events, summary.link);
  return { code: 0, out: lines.join("\n") + "\n", err: "" };
}

/** Text lines of the run projection: effective status, requirement and node buckets, then the first 5 next actions. */
export function projectionLines(p: RunProjection): string[] {
  const ids = (xs: string[]) => (xs.length === 0 ? "none" : xs.join(","));
  const lines = [
    `projection: ${p.status} (run ${p.raw_status}); open requirements: ${ids(p.open_requirements)}; partial: ${ids(p.partials)}; blocked: ${ids(p.blocked)}; covered: ${ids(p.covered)}; skipped: ${ids(p.skipped)}; handoff gaps: ${ids(p.handoff_gaps.map((g) => g.node))}`,
  ];
  for (const a of p.next_actions.slice(0, 5)) lines.push(`next: ${a.text}`);
  if (p.next_actions.length > 5) lines.push(`next: ${p.next_actions.length - 5} more (run status --json)`);
  return lines;
}

// run_fresh_line: read time, run status, node ids grouped by status (group_by sorts by status).
function freshLineOf(run: any, runId: string, nowIso: string, home: string): string {
  const groups = new Map<string, string[]>();
  for (const n of run.nodes ?? []) {
    const g = groups.get(n.status) ?? [];
    g.push(n.id);
    groups.set(n.status, g);
  }
  const parts = [...groups.keys()].sort().map((s) => `${s}=${groups.get(s)!.join(",")}`);
  return `fresh ${nowIso} [${run.status}] ${parts.join(" ")} (read ${paths.runState(home, runId)})`;
}
