import { existsSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../files/atomic-write";
const encoder = new TextEncoder();
import type { LearningArchiveEntryDto } from "../../shared/dto/learning-archive";
import type { ServerContext } from "../types/server-context";

interface ArchiveDocument {
  readonly entries?: unknown;
}

let appendQueue: Promise<void> = Promise.resolve();

export async function appendLearningArchive(ctx: ServerContext, entry: LearningArchiveEntryDto): Promise<void> {
  const append = appendQueue.then(async () => {
    const path = join(ctx.paths.home, "learning-archive.json");
    // An unreadable file must never be overwritten with a one-entry list: keep it aside first.
    if (existsSync(path) && (await Bun.file(path).json().then(() => false, () => true))) {
      renameSync(path, `${path}.corrupt-${Date.now()}`);
    }
    const entries = await listLearningArchive(ctx);
    writeAtomic(ctx.paths.home, path, encoder.encode(`${JSON.stringify({ entries: [entry, ...entries] }, null, 2)}\n`));
  });
  appendQueue = append.catch(() => undefined);
  return append;
}

export async function listLearningArchive(ctx: ServerContext): Promise<LearningArchiveEntryDto[]> {
  const file = Bun.file(join(ctx.paths.home, "learning-archive.json"));
  const value = (await file.json().catch(() => ({ entries: [] }))) as ArchiveDocument;
  if (!Array.isArray(value.entries)) return [];
  return value.entries.filter(isArchiveEntry);
}

function isArchiveEntry(value: unknown): value is LearningArchiveEntryDto {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.branch === "string" &&
    typeof entry.slug === "string" &&
    typeof entry.reason === "string" &&
    (typeof entry.baselineScore === "number" || entry.baselineScore === null) &&
    (typeof entry.candidateScore === "number" || entry.candidateScore === null) &&
    typeof entry.createdAt === "string" &&
    (typeof entry.pullRequestUrl === "string" || entry.pullRequestUrl === null)
  );
}

export interface ImprovementStatus {
  readonly archiveExists: boolean;
  readonly entries: number;
  readonly lastEntryAt: string | null;
  readonly lastBranch: string | null;
  readonly fileModifiedAt: string | null;
}

export async function improvementStatus(ctx: ServerContext): Promise<ImprovementStatus> {
  const path = join(ctx.paths.home, "learning-archive.json");
  const entries = await listLearningArchive(ctx);
  const latest = [...entries].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return {
    archiveExists: existsSync(path),
    entries: entries.length,
    lastEntryAt: latest?.createdAt ?? null,
    lastBranch: latest?.branch ?? null,
    fileModifiedAt: existsSync(path) ? statSync(path).mtime.toISOString() : null,
  };
}
