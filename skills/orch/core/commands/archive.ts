// `dispatch.ts run archive [--dry-run]`: archives every run finished more than 7 days ago (core/runs/archive.ts).
import { orchHome } from "../state/home.ts";
import { archiveFinishedRuns, type ArchiveResult } from "../runs/archive.ts";
import { out } from "../io.ts";
import { errLine } from "./node.ts";

const ARCHIVE_USAGE = "dispatch.ts run archive [--dry-run]";

function describe(r: ArchiveResult): string {
  if (r.status === "archived") return `archived ${r.runId}: ${r.files} file(s), ${r.bytes} bytes`;
  if (r.status === "would-archive") return `would archive ${r.runId}: ${r.files} file(s), ${r.bytes} bytes`;
  if (r.status === "error") return `archive ${r.runId} failed: ${r.reason}`;
  return `skip ${r.runId}: ${r.reason}`;
}

export async function runArchive(args: string[]): Promise<number> {
  let dry = false;
  for (const a of args) {
    if (a === "--dry-run") dry = true;
    else return (errLine(`run archive: unknown argument ${a}\n  usage: ${ARCHIVE_USAGE}`), 2);
  }
  const results = await archiveFinishedRuns(orchHome(), dry);
  for (const r of results) {
    if (r.status !== "skipped") out(describe(r) + "\n");
  }
  const count = (status: ArchiveResult["status"]): number => results.filter((r) => r.status === status).length;
  const verb = dry ? "would archive" : "archived";
  out(`${verb} ${dry ? count("would-archive") : count("archived")} run(s), skipped ${count("skipped")}, failed ${count("error")}\n`);
  return count("error") > 0 ? 1 : 0;
}
