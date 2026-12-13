import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SandboxGroupCreatedSchema,
  SandboxGroupListSchema,
  SandboxGroupSchema,
  SandboxGroupTaskInputSchema,
  type SandboxGroup,
  type SandboxGroupCreated,
} from "../../shared/dto/sandbox";

/**
 * Contract MR1 section A. A fixture copied from the dispatcher (tests/ui-api/contract/) wins when present;
 * otherwise the case is the contract.md example as a typed literal inside this test.
 */
function fixture<T>(name: string, fallback: T): unknown {
  const file = join(import.meta.dir, "contract", `${name}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
}

const group: SandboxGroup = {
  id: "g-1", title: "Rename the flag", created: "2026-12-13T10:00:00Z", updated: "2026-12-13T10:05:00Z", state: "partial",
  repos: ["barnuri/a", "barnuri/b"],
  children: [
    { repo: "barnuri/a", id: "t-1", issue: 4, issue_url: "https://github.com/barnuri/a/issues/4", state: "pr-open", pr_url: "https://github.com/barnuri/a/pull/5", attempts: 1, started: null, updated: null, model: "free/private", policy: "no-train", reason: null },
    { repo: "barnuri/b", id: null, issue: null, issue_url: null, state: "failed", pr_url: null, attempts: 0, started: null, updated: null, model: null, policy: "any", reason: "issue creation failed: 404" },
  ],
};
const created: SandboxGroupCreated = {
  group_id: "g-1",
  children: [
    { repo: "barnuri/a", id: "t-1", issue_url: "https://github.com/barnuri/a/issues/4", error: null },
    { repo: "barnuri/b", id: null, issue_url: null, error: "issue creation failed: 404" },
  ],
};

describe("task group contract", () => {
  test("GET /task-groups/:id", () => {
    const parsed = SandboxGroupSchema.parse(fixture("task-group", group));
    expect(parsed.children.length).toBe(parsed.repos.length);
  });
  test("GET /task-groups", () => {
    expect(SandboxGroupListSchema.parse(fixture("task-groups-list", { groups: [group] })).groups[0]?.id).toBeTruthy();
  });
  test("POST /tasks group reply, a failing repo keeps its error", () => {
    SandboxGroupCreatedSchema.parse(fixture("task-group-created", created));
    const parsed = SandboxGroupCreatedSchema.parse(created);
    expect(parsed.children.some((child) => child.error !== null && child.id === null)).toBe(true);
  });
  test("a child without a task is queued or failed with a null id", () => {
    expect(SandboxGroupSchema.parse({ ...group, children: [{ ...group.children[1], state: "queued", reason: null }] }).children[0]?.id).toBeNull();
  });
  test("every derived group state is accepted and an unknown one is not", () => {
    for (const state of ["queued", "running", "done", "partial", "failed", "cancelled"]) expect(SandboxGroupSchema.safeParse({ ...group, state }).success).toBe(true);
    expect(SandboxGroupSchema.safeParse({ ...group, state: "pr-open" }).success).toBe(false);
  });
  test("request: 1 to 8 repos, strict", () => {
    const ok = { repos: ["a/b"], title: "t", body: "" };
    expect(SandboxGroupTaskInputSchema.safeParse(ok).success).toBe(true);
    expect(SandboxGroupTaskInputSchema.safeParse({ ...ok, repos: [] }).success).toBe(false);
    expect(SandboxGroupTaskInputSchema.safeParse({ ...ok, repos: Array.from({ length: 9 }, (_, i) => `a/r${i}`) }).success).toBe(false);
    expect(SandboxGroupTaskInputSchema.safeParse({ ...ok, repo: "a/b" }).success).toBe(false);
  });
});
