import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { RouteHandler } from "../http/route";
import { jsonResponse, notFound } from "../http/responses";
import { runExists } from "../runs/runs-reader";
import type { ServerContext } from "../types/server-context";

/** Health tile input for one run: counts of findings by code and label, read from <run>/findings.jsonl. */
export interface FindingsSummary {
  run: string;
  total: number;
  by_code: { code: string; count: number }[];
  labels: Record<"caught" | "missed" | "false_positive" | "unlabelled", number>;
}

export function summariseFindings(run: string, lines: string, node?: string): FindingsSummary {
  const counts = new Map<string, number>();
  const labels: FindingsSummary["labels"] = { caught: 0, missed: 0, false_positive: 0, unlabelled: 0 };
  let total = 0;
  for (const line of lines.split("\n")) {
    if (line.trim() === "") continue;
    let f: { code?: unknown; label?: unknown; evidence?: unknown };
    try { f = JSON.parse(line); } catch { continue; }
    if (node !== undefined && !(Array.isArray(f.evidence) && (f.evidence as unknown[]).includes(node))) continue;
    total++;
    const code = typeof f.code === "string" ? f.code : "unknown";
    counts.set(code, (counts.get(code) ?? 0) + 1);
    const l = f.label;
    labels[l === "caught" || l === "missed" || l === "false_positive" ? l : "unlabelled"]++;
  }
  const by_code = [...counts].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  return { run, total, by_code, labels };
}

/** `GET /api/runs/{id}/findings`: the health tile's counts. 404 for an unknown run; an empty summary when no findings file. */
export function runFindingsHandler(ctx: ServerContext): RouteHandler {
  return async (_req: Request, params: Readonly<Record<string, string>>): Promise<Response> => {
    const id = params.id ?? "";
    if (!runExists(ctx.paths, id)) return notFound();
    const file = join(ctx.paths.runs, id, "findings.jsonl");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const node = new URL(_req.url).searchParams.get("node") ?? undefined;
    return jsonResponse(200, summariseFindings(id, text, node));
  };
}
