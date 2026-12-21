// Run-end self-review: compares each handoff's claims with the evidence the run recorded.
// Claims are the handoff lines that say a thing is done, passing or verified. Evidence is the node's result,
// the log tail and the requirement status. A claim with no matching evidence is a finding. Mechanical only, no LLM.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { testCountEvidence } from "./node.ts";

export interface SelfReviewFinding { node: string; claim: string; evidence: string }

const CLAIM = /\b(all tests pass|tests pass|passed|verified|deployed|works|done|fixed|no errors?)\b/i;
const NEGATED = /\b(not|no|never|unverified|failed|fail|did not|didn't)\b/i;

export function handoffClaims(text: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => CLAIM.test(l) && !NEGATED.test(l)).slice(0, 20);
}

export function selfReview(
  nodes: Array<{ id: string; status: string; result?: { verdict?: string }; downgraded_from?: string; job_id?: string }>,
  handoffFor: (nodeId: string) => string | null,
  logTailFor: (nodeId: string) => string | null,
): SelfReviewFinding[] {
  const out: SelfReviewFinding[] = [];
  for (const n of nodes) {
    const h = handoffFor(n.id);
    if (h === null || h === "") continue;
    const claims = handoffClaims(h);
    if (claims.length === 0) continue;
    // Retro already bounds the tail by character count. Keep all lines in that window.
    const log = logTailFor(n.id) ?? "";
    const hasError = /(?:Exit code [1-9]|\(fail\)|ETARGET|Error:)/.test(log) || testCountEvidence(log) !== null;
    for (const c of claims) {
      if (n.downgraded_from === "full") out.push({ node: n.id, claim: c, evidence: "result downgraded from full by the log check" });
      else if (/\b(tests? pass|passed)\b/i.test(c) && hasError) out.push({ node: n.id, claim: c, evidence: "log tail shows an error marker" });
    }
  }
  return out;
}

export function readHandoff(dir: string): string | null {
  const f = join(dir, "handoff.md");
  return existsSync(f) ? readFileSync(f, "utf8") : null;
}
