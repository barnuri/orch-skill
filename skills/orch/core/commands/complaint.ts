// `dispatch.ts run complaint <run-id> "<user message>"`: the intake hook. A complaint is recorded as a labelled finding;
// the same message is filed as a requirement through `req add` so the run tracks the ask. Non-complaints are a no-op (exit 0).
import { orchHome } from "../state/home.ts";
import { errLine, resolveRun } from "./node.ts";
import { appendFinding } from "../runs/findings.ts";
import { complaintFinding } from "../runs/complaint.ts";
import { reqAdd } from "./req.ts";

export const RUN_COMPLAINT_USAGE = `dispatch.ts run complaint <run-id> "<user message>"`;

export async function runComplaintCmd(args: string[]): Promise<number> {
  if (args.length < 2) return (errLine(`usage: ${RUN_COMPLAINT_USAGE}`), 2);
  const home = orchHome();
  const runId = await resolveRun(home, args[0]!);
  if (runId === null) return 1;
  const text = args.slice(1).join(" ").trim();
  const f = complaintFinding(text, new Date().toISOString());
  if (f === null) {
    process.stdout.write("not a complaint: no finding recorded\n");
    return 0;
  }
  appendFinding(home, runId, f);
  const rc = await reqAdd([runId, text]);
  process.stdout.write(`complaint recorded for ${runId}${rc === 0 ? " and filed with req add" : ` (req add exit ${rc})`}\n`);
  return rc === 0 ? 0 : 1;
}
