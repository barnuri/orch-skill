import { expect, test } from "bun:test";
import { sandboxFailureColumn } from "./board-column";
import { sandboxCards } from "./sandbox-cards";

const refusal = "Refused: the task pins sandbox-model: native:example, a may-train source, but this repository is no-train";

test("policy refusals and quota waits stay visible outside a failed parent", () => {
  const task = { repo: "owner/example", state: "failed" };
  const cards = sandboxCards("host", "Host", [
    { ...task, id: "parent", children: [{ task_id: "policy" }, { task_id: "quota" }] },
    { ...task, id: "policy", reason: `${refusal} (private, internal or unknown visibility).` },
    { ...task, id: "quota", state: "waiting-quota" },
  ]);
  expect(cards.map((card) => card.column)).toEqual(["failed", "needs-me", "stalled"]);
});

test("only a confirmed model policy refusal needs intervention", () => {
  expect(sandboxFailureColumn(refusal)).toBe("needs-me");
  expect(sandboxFailureColumn(`${refusal} (private, internal or unknown visibility).`)).toBe("needs-me");
  expect(sandboxFailureColumn(` ${refusal}. Pick another model.`)).toBe("needs-me");
  for (const reason of [null, undefined, "", "connection refused", "Refused: quota exhausted", "no-train", `log mentions ${refusal}`, `${refusal}-exempt`]) {
    expect(sandboxFailureColumn(reason)).toBe("failed");
  }
});
