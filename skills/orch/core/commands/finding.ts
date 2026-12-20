// `dispatch.ts run finding <run-id> <code> "<text>" [--evidence a,b] [--label caught|missed|false_positive]`: appends one
// finding to <run>/findings.jsonl. Used by the watchdog (false settled pings), by the coordinator (user complaints that are
// not requirements) and by a reviewer who labels a finding for the Detection section of the retro.
import { orchHome } from "../state/home.ts";
import { errLine, resolveRun } from "./node.ts";
import { appendFinding, LABELS, type DetectionLabel } from "../runs/findings.ts";

export const RUN_FINDING_USAGE = `dispatch.ts run finding <run-id> <code> "<text>" [--evidence a,b] [--label caught|missed|false_positive]`;

export async function runFindingCmd(args: string[]): Promise<number> {
  const pos: string[] = [];
  let evidence: string[] = [];
  let label: DetectionLabel | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--evidence") evidence = (args[++i] ?? "").split(",").filter(Boolean);
    else if (args[i] === "--label") {
      const v = args[++i] ?? "";
      if (!(LABELS as readonly string[]).includes(v)) return (errLine(`run finding: --label must be one of ${LABELS.join(", ")}`), 2);
      label = v as DetectionLabel;
    } else pos.push(args[i]!);
  }
  if (pos.length < 3) return (errLine(`usage: ${RUN_FINDING_USAGE}`), 2);
  const home = orchHome();
  const runId = await resolveRun(home, pos[0]!);
  if (runId === null) return 1;
  appendFinding(home, runId, { at: new Date().toISOString(), code: pos[1]!, text: pos.slice(2).join(" "), evidence, ...(label ? { label } : {}) });
  process.stdout.write(`finding ${pos[1]} recorded for ${runId}\n`);
  return 0;
}
