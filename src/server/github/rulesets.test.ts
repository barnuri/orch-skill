import { describe, expect, test } from "bun:test";

import { buildRepositoryRulesetPlan, ghxApplyCommand } from "./rulesets";

describe("repository ruleset plan", () => {
  test("protects the default branch without requiring an owner-gate", () => {
    const plan = buildRepositoryRulesetPlan({ owner: "barnuri", repo: "agent-sandbox", defaultBranch: "main" });
    expect(plan.ruleset).toMatchObject({
      enforcement: "active",
      conditions: { ref_name: { include: ["refs/heads/main"] } },
    });
    expect((plan.ruleset as { rules: object[] }).rules).toEqual([
      { type: "deletion" },
      { type: "non_fast_forward" },
      expect.objectContaining({ type: "pull_request" }),
    ]);
    expect(plan.commands).toHaveLength(1);
    expect(plan.commands[0]).toMatchObject({
      label: "Create the protected-branch ruleset",
      args: ["api", "--method", "POST", "/repos/barnuri/agent-sandbox/rulesets", "--input", "-"],
    });
  });

  test("quotes command payloads and rejects path traversal", () => {
    const command = { label: "test", args: ["api", "--input", "-"], body: {} };
    const rendered = ghxApplyCommand(command, JSON.stringify({ owner: "o'hare" }));
    expect(rendered).toContain("o'\"'\"'hare");
    expect(() => buildRepositoryRulesetPlan({ owner: "../x", repo: "r", defaultBranch: "main" })).toThrow("Invalid owner");
  });
});
