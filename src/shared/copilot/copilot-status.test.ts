import { expect, test } from "bun:test";
import { isFreeCopilotPlan, parseCopilotStatus } from "./copilot-status";

test("reads the last status line and ignores noise and bad json", () => {
  const output = ["Enter code ABCD-1234", 'COPILOT_STATUS {"signedIn":false}', "COPILOT_STATUS {bad", 'COPILOT_STATUS {"signedIn":true,"login":"octo","plan":"free"}'].join("\n");
  expect(parseCopilotStatus(output)).toEqual({ signedIn: true, login: "octo", plan: "free" });
  expect(parseCopilotStatus("nothing here")).toBeNull();
});

test("only a free plan is free: paid and unknown plans stay off", () => {
  expect(isFreeCopilotPlan({ signedIn: true, plan: "free" })).toBe(true);
  expect(isFreeCopilotPlan({ signedIn: true, plan: "individual_pro" })).toBe(false);
  expect(isFreeCopilotPlan({ signedIn: true })).toBe(false);
  expect(isFreeCopilotPlan({ signedIn: false, plan: "free" })).toBe(false);
});
