// `dispatch.ts run finding <run-id> <code> "<text>" [--evidence a,b]`: appends one finding to <run>/findings.jsonl.
// Used by the watchdog (false settled pings) and by the coordinator (user complaints that are not requirements).
import { orchHome } from "../state/home.ts";
import { errLine, resolveRun } from "./node.ts";
import { appendFinding } from "../runs/findings.ts";

export const RUN_FINDING_USAGE = `dispatch.ts run finding <run-id> <code> "<text>" [--evidence a,b]`;

export async function runFindingCmd(args: string[]): Promise<number> {
  const pos: string[] = [];
  let evidence: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--evidence") evidence = (args[++i] ?? "").split(",").filter(Boolean);
    else pos.push(args[i]!);
  }
  if (pos.length < 3) return (errLine(`usage: ${RUN_FINDING_USAGE}`), 2);
  const home = orchHome();
  const runId = await resolveRun(home, pos[0]!);
  if (runId === null) return 1;
  appendFinding(home, runId, { at: new Date().toISOString(), code: pos[1]!, text: pos.slice(2).join(" "), evidence });
  process.stdout.write(`finding ${pos[1]} recorded for ${runId}\n`);
  return 0;
}
