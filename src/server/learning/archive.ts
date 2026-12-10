import { join } from "node:path";
import type { LearningArchiveEntryDto } from "../../shared/dto/learning-archive";
import type { ServerContext } from "../types/server-context";

interface ArchiveDocument {
  readonly entries?: unknown;
}

export async function listLearningArchive(ctx: ServerContext): Promise<LearningArchiveEntryDto[]> {
  const file = Bun.file(join(ctx.paths.home, "learning-archive.json"));
  const value = await file.json().catch(() => ({ entries: [] })) as ArchiveDocument;
  if (!Array.isArray(value.entries)) return [];
  return value.entries.filter(isArchiveEntry);
}

function isArchiveEntry(value: unknown): value is LearningArchiveEntryDto {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.branch === "string"
    && typeof entry.slug === "string"
    && typeof entry.reason === "string"
    && (typeof entry.baselineScore === "number" || entry.baselineScore === null)
    && (typeof entry.candidateScore === "number" || entry.candidateScore === null)
    && typeof entry.createdAt === "string"
    && (typeof entry.pullRequestUrl === "string" || entry.pullRequestUrl === null);
}
