// Run archive: for a run finished more than ARCHIVE_AFTER_DAYS ago, moves its heavy node output and attempts into
// one tar.gz under <home>/runs-archive/. The run keeps state.json (the dashboard list reads it), events.jsonl,
// summary.json and each node's handoff.md. Nothing is unlinked: the tar is verified before the originals go to
// the orch trash (trashPath).
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { paths } from "../state/home.ts";
import { epochOf, nowIso } from "../state/clock.ts";
import { loadRun, type RunState } from "../state/store.ts";
import { trashPath } from "../state/trash.ts";

export const ARCHIVE_AFTER_DAYS = 7;
export const ARCHIVE_DIR = "runs-archive";
export const SUMMARY_FILE = "summary.json";
const HANDOFF_FILE = "handoff.md";
const ATTEMPTS_FILE = "attempts.jsonl";
const FINISHED_STATUSES: readonly string[] = ["done", "error", "cancelled"];
const DAY_SECONDS = 86400;

export interface ArchiveEntry {
  /** Path relative to the run dir, for example `out/n1/result.json`. */
  rel: string;
  bytes: number;
}

export interface ArchiveResult {
  runId: string;
  status: "archived" | "would-archive" | "skipped" | "error";
  reason: string;
  files: number;
  bytes: number;
}

export function archiveTarPath(home: string, runId: string): string {
  return join(home, ARCHIVE_DIR, `${runId}.tar.gz`);
}

export function isArchived(home: string, runId: string): boolean {
  return existsSync(archiveTarPath(home, runId));
}

async function listDirs(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

async function sizeOf(path: string): Promise<number> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => null);
  if (entries === null) {
    return Bun.file(path).size;
  }
  let total = 0;
  for (const e of entries) {
    total += await sizeOf(join(path, e.name));
  }
  return total;
}

/** The heavy files of a run: every out/<node>/ entry except handoff.md, and each node's attempts.jsonl. */
export async function heavyEntries(runDir: string): Promise<ArchiveEntry[]> {
  const entries: ArchiveEntry[] = [];
  for (const node of await listDirs(join(runDir, "out"))) {
    for (const name of (await readdir(join(runDir, "out", node))).sort()) {
      if (name === HANDOFF_FILE) {
        continue;
      }
      const rel = join("out", node, name);
      entries.push({ rel, bytes: await sizeOf(join(runDir, rel)) });
    }
  }
  for (const node of await listDirs(join(runDir, "nodes"))) {
    const rel = join("nodes", node, ATTEMPTS_FILE);
    if (existsSync(join(runDir, rel))) {
      entries.push({ rel, bytes: await sizeOf(join(runDir, rel)) });
    }
  }
  return entries;
}

function isEligible(run: RunState, cutoffSeconds: number): boolean {
  if (!FINISHED_STATUSES.includes(run.status)) {
    return false;
  }
  const finished = run.finished ? epochOf(String(run.finished)) : null;
  return finished !== null && finished < cutoffSeconds;
}

function tarCovers(name: string, rels: string[]): boolean {
  return rels.some((rel) => name === rel || name.startsWith(`${rel}/`));
}

/** Writes the tar to a temp name, lists it, and renames it into place only when every entry is in it. */
async function writeTarVerified(home: string, runDir: string, runId: string, rels: string[]): Promise<number> {
  const finalPath = archiveTarPath(home, runId);
  const tmp = `${finalPath}.tmp.${process.pid}`;
  await mkdir(join(home, ARCHIVE_DIR), { recursive: true });
  const made = Bun.spawn(["tar", "-czf", tmp, "-C", runDir, ...rels], { stdout: "ignore", stderr: "pipe" });
  if ((await made.exited) !== 0) {
    throw new Error(`tar failed: ${await new Response(made.stderr).text()}`);
  }
  const listed = Bun.spawn(["tar", "-tzf", tmp], { stdout: "pipe", stderr: "pipe" });
  const names = (await new Response(listed.stdout).text()).split("\n").filter((n) => n !== "").map((n) => n.replace(/\/$/, ""));
  if ((await listed.exited) !== 0 || !names.every((n) => tarCovers(n, rels)) || !rels.every((rel) => names.some((n) => tarCovers(n, [rel])))) {
    await trashPath(home, tmp);
    throw new Error(`tar listing does not match the ${rels.length} entries`);
  }
  await rename(tmp, finalPath);
  return (await Bun.file(finalPath).size);
}

async function readRequirements(runDir: string): Promise<Array<{ id: string; status: string }>> {
  const text = await readFile(join(runDir, "requirements.json"), "utf8").catch(() => null);
  if (text === null) {
    return [];
  }
  const ledger = JSON.parse(text) as { requirements?: Array<{ id?: unknown; status?: unknown }> };
  return (ledger.requirements ?? []).map((r) => ({ id: String(r.id ?? ""), status: String(r.status ?? "open") }));
}

function countBy(values: string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const v of values) {
    counts[v] = (counts[v] ?? 0) + 1;
  }
  return counts;
}

async function writeSummary(runDir: string, run: RunState, archive: { files: number; bytes: number; archiveBytes: number }): Promise<void> {
  const requirements = await readRequirements(runDir);
  const summary = {
    run_id: run.run_id,
    title: run.title ?? "",
    status: run.status,
    finish_reason: run.force_finish_reason ?? null,
    started: run.started,
    finished: run.finished,
    archived_at: nowIso(),
    nodes: { total: run.nodes.length, by_status: countBy(run.nodes.map((n) => String(n.status))) },
    requirements: { total: requirements.length, by_status: countBy(requirements.map((r) => r.status)), items: requirements },
    archive: { file: `${ARCHIVE_DIR}/${run.run_id}.tar.gz`, files: archive.files, bytes_raw: archive.bytes, bytes_tar_gz: archive.archiveBytes },
  };
  const target = join(runDir, SUMMARY_FILE);
  const tmp = `${target}.tmp.${process.pid}`;
  await writeFile(tmp, JSON.stringify(summary, null, 2) + "\n");
  await rename(tmp, target);
}

/** Archives one run. `dry` reports what would move and changes nothing. Never throws for a skipped run. */
export async function archiveRun(home: string, runId: string, dry: boolean, nowSeconds: number = Math.floor(Date.now() / 1000)): Promise<ArchiveResult> {
  const base = { runId, files: 0, bytes: 0 };
  const run = await loadRun(home, runId);
  if (!run) {
    return { ...base, status: "skipped", reason: "no state.json" };
  }
  if (!isEligible(run, nowSeconds - ARCHIVE_AFTER_DAYS * DAY_SECONDS)) {
    return { ...base, status: "skipped", reason: "not finished for more than the archive age" };
  }
  if (isArchived(home, runId)) {
    return { ...base, status: "skipped", reason: "already archived" };
  }
  const runDir = join(paths.runs(home), runId);
  const entries = await heavyEntries(runDir);
  const bytes = entries.reduce((sum, e) => sum + e.bytes, 0);
  if (entries.length === 0) {
    return { ...base, status: "skipped", reason: "no heavy output" };
  }
  if (dry) {
    return { runId, status: "would-archive", reason: "", files: entries.length, bytes };
  }
  const rels = entries.map((e) => e.rel);
  const archiveBytes = await writeTarVerified(home, runDir, runId, rels);
  await writeSummary(runDir, run, { files: entries.length, bytes, archiveBytes });
  for (const rel of rels) {
    await trashPath(home, join(runDir, rel));
  }
  return { runId, status: "archived", reason: "", files: entries.length, bytes };
}

/** Archives every eligible run under the orch home. One run's failure does not stop the others. */
export async function archiveFinishedRuns(home: string, dry: boolean): Promise<ArchiveResult[]> {
  const results: ArchiveResult[] = [];
  const names = (await readdir(paths.runs(home)).catch(() => [] as string[])).sort();
  for (const runId of names) {
    try {
      results.push(await archiveRun(home, runId, dry));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      results.push({ runId, status: "error", reason, files: 0, bytes: 0 });
    }
  }
  return results;
}
