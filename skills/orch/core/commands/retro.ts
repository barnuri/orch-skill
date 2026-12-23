// `dispatch.ts run retro <run> [--json] [--no-write]`: builds the run retro (core/runs/retro.ts) and writes
// <run-dir>/retro.json and retro.md. `retroAfterDone` runs when a run becomes done: it writes the retro,
// saves the top 3 fixes as lessons (lessons.json, the learn loop) and starts the optional retro-writer job.
// Every step there is best-effort: a retro problem never blocks or fails `run finish`.
import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { buildRetro, parseEvents, parseRolloutLines, renderRetroMd, type RetroData } from "../runs/retro.ts";
import { addLesson, listLessons } from "../lessons.ts";
import { readFindings } from "../runs/findings.ts";
import { lessonText, lessonsDue, repeatedCodes } from "../runs/lessons-loop.ts";
import { orchHome, paths } from "../state/home.ts";
import { nowIso } from "../state/clock.ts";

export const RUN_RETRO_USAGE = "dispatch.ts run retro <run-id> [--json] [--no-write]";
export const RETRO_NEXT_FILE = "retro-next.md";
export const RETRO_LESSONS = 3;

const read = (f: string): string => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const readJson = (f: string): any => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const writeAtomic = (f: string, text: string): void => { const t = `${f}.tmp.${process.pid}`; writeFileSync(t, text); renameSync(t, f); };

// Clock seam for tests: ORCH_RETRO_NOW fixes "now" for a live run.
const retroNow = (): string => process.env.ORCH_RETRO_NOW || nowIso();

export function buildRetroFor(home: string, runId: string, now = retroNow()): RetroData | null {
  const dir = join(paths.runs(home), runId);
  const state = readJson(join(dir, "state.json"));
  if (!state) return null;
  const reqs = readJson(join(dir, "requirements.json"));
  // Fallback cost source: jobs/<job_id>/usage.json (read-only), attached as job_usage.
  const withUsage = { ...state, nodes: (state.nodes ?? []).map((n: any) => {
    const u = n?.job_id ? readJson(join(paths.jobs(home), String(n.job_id), "usage.json")) : null;
    return u ? { ...n, job_usage: u } : n;
  }) };
  return buildRetro({
    state: withUsage,
    events: parseEvents(read(join(dir, "events.jsonl"))),
    requirements: Array.isArray(reqs) ? reqs : Array.isArray(reqs?.requirements) ? reqs.requirements : [],
    rolloutQueue: parseRolloutLines(read(join(dir, "rollout-queue.md"))),
    rolloutDone: parseRolloutLines(read(join(dir, "rollout-done.md"))),
    stored: readFindings(home, runId),
    lessonCodes: lessonCodesFor(home, runId),
    now,
  });
}

export function retroNext(home: string, runId: string): string | null {
  const f = join(paths.runs(home), runId, RETRO_NEXT_FILE);
  return existsSync(f) ? read(f) : null;
}

export function writeRetro(home: string, runId: string, data: RetroData): void {
  const dir = join(paths.runs(home), runId);
  writeAtomic(join(dir, "retro.json"), JSON.stringify(data, null, 2) + "\n");
  writeAtomic(join(dir, "retro.md"), renderRetroMd(data, retroNext(home, runId)));
}

export async function runRetro(args: string[]): Promise<number> {
  const runId = args[0] ?? "";
  const flags = args.slice(1);
  const bad = flags.find((f) => f !== "--json" && f !== "--no-write");
  if (!runId || runId.startsWith("--") || bad) {
    process.stderr.write(`${bad ? `run retro: unknown argument ${bad}\n` : ""}usage: ${RUN_RETRO_USAGE}\n`);
    return 2;
  }
  const home = orchHome();
  const data = buildRetroFor(home, runId);
  if (!data) return (process.stderr.write(`run ${runId}: unknown run\n`), 2);
  if (!flags.includes("--no-write")) writeRetro(home, runId, data);
  process.stdout.write(flags.includes("--json") ? JSON.stringify(data, null, 2) + "\n" : renderRetroMd(data, retroNext(home, runId)));
  return 0;
}

// The top findings, saved once per (repo, text) to lessons.json so the next run on the repo starts with them.
export async function saveRetroLessons(home: string, data: RetroData, repo: string): Promise<number> {
  let saved = 0;
  for (const f of data.findings.slice(0, RETRO_LESSONS)) {
    await addLesson(home, { repo, text: `retro ${f.code}: ${f.fix}`, evidence: [{ type: "retro", id: `${data.run_id}/${f.code}`, detail: `${f.rule} (value ${f.value})` }] });
    saved++;
  }
  return saved;
}

// Repeated finding codes (seen twice or more in this run) that have no lesson yet for the repo become one lesson each.
export async function saveRepeatLessons(home: string, runId: string, repo: string): Promise<number> {
  const due = lessonsDue(repeatedCodes(readFindings(home, runId)), (await listLessons(home, repo)).map((l) => l.text));
  for (const r of due) await addLesson(home, { repo, text: lessonText(r), evidence: [{ type: "finding", id: `${runId}/${r.code}`, detail: `seen ${r.count} times` }] });
  return due.length;
}

// Retro lessons for a repo, newest first, for `run start` to print.
export async function retroLessonsFor(home: string, repo: string): Promise<string[]> {
  const all = await listLessons(home, repo);
  return all.filter((l) => l.status === "applied" && l.text.startsWith("retro ")).reverse().slice(0, RETRO_LESSONS).map((l) => l.text);
}

interface WriterPick { profile: string | null; reason: string }

// settings.retro.writer: "off" turns the writer off; settings.retro.writer_profile names the profile;
// otherwise the first profile marked cost "free", else the default profile. ORCH_RETRO_WRITER=0 turns it off.
export function pickWriterProfile(home: string): WriterPick {
  if (process.env.ORCH_RETRO_WRITER === "0") return { profile: null, reason: "ORCH_RETRO_WRITER=0" };
  const p = readJson(paths.profiles(home)) ?? {};
  const s = p.settings?.retro ?? {};
  if (s.writer === "off" || s.writer === false) return { profile: null, reason: "settings.retro.writer is off" };
  const profiles = p.profiles ?? {};
  if (typeof s.writer_profile === "string" && profiles[s.writer_profile]) return { profile: s.writer_profile, reason: "settings.retro.writer_profile" };
  const free = Object.entries<any>(profiles).find(([, v]) => v?.cost === "free" && v?.harness !== "llm-hub-chat");
  if (free) return { profile: free[0], reason: "first free profile" };
  const def = p.settings?.default_profile;
  return typeof def === "string" && profiles[def] ? { profile: def, reason: "default profile" } : { profile: null, reason: "no profile" };
}

export function writerPrompt(home: string, runId: string, dispatchPath: string): string {
  const dir = join(paths.runs(home), runId);
  return [
    `You are the retro-writer for orch run ${runId}. Read ONLY ${join(dir, "retro.json")} (deterministic findings: codes T1.., rule, value, evidence, fix).`,
    `Write ${join(dir, RETRO_NEXT_FILE)}: at most 8 bullets for "What to change next run". Each bullet names a finding code and one concrete change, using only the facts in retro.json. Do not invent numbers or causes. No headings.`,
    `Then run: bun ${dispatchPath} run retro ${runId} > /dev/null`,
    "Do not edit any other file. Do not commit. Stop after that.",
  ].join("\n");
}

// Starts the writer as a detached `dispatch.ts start` job (no run node, so the finished run stays finished).
export function startRetroWriter(home: string, runId: string): string {
  const pick = pickWriterProfile(home);
  if (!pick.profile) return `retro-writer skipped: ${pick.reason}`;
  const dispatchPath = process.env.ORCH_DISPATCH || join(import.meta.dir, "../../scripts/dispatch.ts");
  const promptFile = join(paths.runs(home), runId, "retro-writer-prompt.md");
  writeAtomic(promptFile, writerPrompt(home, runId, dispatchPath) + "\n");
  const child = spawn(process.execPath, [dispatchPath, "start", "--profile", pick.profile, `@${promptFile}`], { detached: true, stdio: "ignore", env: { ...process.env, HARNESS_ORCH_HOME: home } });
  child.on("error", () => undefined);
  child.unref();
  return `retro-writer started on ${pick.profile} (${pick.reason})`;
}

// Run-end self-review: handoff claims vs recorded evidence, written as findings. Best-effort.
async function runSelfReview(home: string, runId: string): Promise<void> {
  const { selfReview, readHandoff } = await import("../runs/self-review.ts");
  const { appendFinding } = await import("../runs/findings.ts");
  const state = readJson(join(paths.runs(home), runId, "state.json")) ?? {};
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const out = selfReview(
    nodes,
    (id) => readHandoff(paths.runOutDir(home, runId, id)),
    (id) => {
      const job = nodes.find((n: { id: string; job_id?: string }) => n.id === id)?.job_id;
      if (!job) return null;
      try { return readFileSync(join(paths.jobs(home), job, "log"), "utf8").slice(-8000); } catch { return null; }
    },
  );
  for (const f of out) appendFinding(home, runId, { at: new Date().toISOString(), code: "self-review", text: `${f.node}: handoff claims "${f.claim}", ${f.evidence}`, evidence: [f.node] });
}

export async function retroAfterDone(home: string, runId: string): Promise<void> {
  try {
    const data = buildRetroFor(home, runId);
    if (!data) return;
    writeRetro(home, runId, data);
    const state = readJson(join(paths.runs(home), runId, "state.json")) ?? {};
    await saveRetroLessons(home, data, String(state.repo ?? ""));
    await saveRepeatLessons(home, runId, String(state.repo ?? ""));
    await runSelfReview(home, runId);
    const note = startRetroWriter(home, runId);
    process.stderr.write(`retro: ${join(paths.runs(home), runId, "retro.md")} (idle ${data.idle.pct_of_wall}%, ${data.findings.length} finding(s)); ${note}\n`);
  } catch (e) {
    process.stderr.write(`retro: skipped (${(e as Error).message})\n`);
  }
}

// Codes of the retro lessons saved for this run's repo (lessons.json, read sync). Used by the Detection section.
export function lessonCodesFor(home: string, runId: string): string[] {
  const state = readJson(join(paths.runs(home), runId, "state.json"));
  const repo = String(state?.repo ?? "");
  const lessons: any[] = readJson(join(home, "lessons.json"))?.lessons ?? [];
  return lessons.filter((l) => l.repo === repo && String(l.text ?? "").startsWith("retro ")).map((l) => String(l.text).slice(6).split(":")[0]!);
}
