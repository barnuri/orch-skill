import { expect, test } from "bun:test";
import { verifierPrompt } from "../../core/commands/req-flow.ts";

test("verifier prompt requires a clean origin/master worktree", () => {
  const p = verifierPrompt("r1", { id: "N1", text: "t", evidence: [] } as any, [], "verify-N1");
  expect(p).toContain("origin/master in a clean worktree");
  expect(p).toContain("Never check the deploy checkout");
});
