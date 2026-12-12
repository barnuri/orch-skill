import { createHash } from "node:crypto";

import type { InstallPlan, InstallPlanRow } from "../../../shared/dto/sandbox-install";

const HEADER = /^\s*Dependency\s+Status\s+Version\s+Minimum\s+Action\s*$/;
const NEXT_STEP = /^\s*NEXT STEP:\s*(.+)$/m;
const RESUME_MARKERS = /needs-reboot|reboot needed|rerun the same command|run the same command again/i;

function rowStatus(text: string): InstallPlanRow["status"] {
  const value = text.trim().toLowerCase();
  if (value === "ok") return "present";
  if (value === "missing") return "missing";
  if (value === "outdated") return "outdated";
  if (value.startsWith("installed")) return "present";
  return "unknown";
}

/** True when the installer asked for a reboot or another run of the same command. */
export function needsResume(output: string): boolean {
  return RESUME_MARKERS.test(output);
}

/** Cuts each row at the column offsets of the header, so names such as "Docker Desktop" stay whole. */
function windowsRows(lines: readonly string[]): InstallPlanRow[] {
  const headerAt = lines.findIndex((line) => HEADER.test(line));
  if (headerAt < 0) return [];
  const header = lines[headerAt] as string;
  const at = (word: string): number => header.indexOf(word);
  const [status, version, minimum, action] = [at("Status"), at("Version"), at("Minimum"), at("Action")] as const;
  const rows: InstallPlanRow[] = [];
  for (const line of lines.slice(headerAt + 1)) {
    if (line.trim() === "") {
      if (rows.length > 0) break;
      continue;
    }
    if (/^\s*-+\s/.test(line)) continue;
    const cell = (from: number, to?: number): string => line.slice(from, to).trim();
    rows.push({
      name: cell(0, status),
      status: rowStatus(cell(status, version)),
      detail: `version ${cell(version, minimum)}, minimum ${cell(minimum, action)}`,
      action: cell(action),
    });
  }
  return rows;
}

/** macOS and Linux: `--dry-run` prints one command per line. Each command is one step to run. */
function bootstrapRows(lines: readonly string[]): InstallPlanRow[] {
  return lines
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("Warning:"))
    .map((line) => ({ name: line.split(/\s+/).slice(0, 2).join(" "), status: "missing" as const, detail: "will run", action: line }));
}

function planId(rows: readonly InstallPlanRow[], checkCommand: string): string {
  return createHash("sha256").update(JSON.stringify([checkCommand, rows])).digest("hex").slice(0, 16);
}

/** Turns the output of a check run into the plan table. `info` is the output of info.ps1, or "". */
export function parsePlan(platform: NodeJS.Platform, checkOutput: string, infoOutput: string, checkCommand: string): InstallPlan {
  const lines = checkOutput.split(/\r?\n/);
  const rows = platform === "win32" ? windowsRows(lines) : bootstrapRows(lines);
  const pending = rows.filter((row) => row.status !== "present" || (row.action !== "" && row.action !== "none"));
  const upToDate = platform === "win32" ? rows.length > 0 && rows.every((row) => row.status === "present" && (row.action === "none" || row.action === "")) : false;
  const fromInfo = NEXT_STEP.exec(infoOutput)?.[1]?.trim();
  const nextStep =
    fromInfo ?? (upToDate ? "Nothing to install." : pending.length > 0 ? `Apply the plan: ${pending.length} step${pending.length === 1 ? "" : "s"} to run.` : "Check output has no plan. Read the output below.");
  return { id: planId(rows, checkCommand), rows, nextStep, upToDate };
}
