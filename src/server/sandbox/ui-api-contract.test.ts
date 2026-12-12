import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { newChatId } from "../../web/pages/sandbox/ChatPage";
import { CHAT_ID_PATTERN, SandboxRepoListSchema, SandboxTaskCreatedSchema, SandboxTaskListSchema, taskItems } from "../../shared/dto/sandbox";

/**
 * Contract: the files in ./contract are the output of the real agent-sandbox ui-api handler
 * (agent-sandbox tests/ui-api/contract.test.ts writes and checks them). The orch client schemas must accept them.
 * When the dispatcher changes a response, copy the new files here.
 */
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dir, "contract", `${name}.json`), "utf8"));

describe("ui-api contract: orch client schemas accept the real handler output", () => {
  test("GET /tasks, empty", () => {
    expect(taskItems(SandboxTaskListSchema.parse(fixture("tasks-empty")))).toEqual([]);
  });
  test("GET /tasks, with a task", () => {
    const [task] = taskItems(SandboxTaskListSchema.parse(fixture("tasks-list")));
    expect(task?.state).toBe("pr-open");
  });
  test("GET /repos", () => {
    expect(SandboxRepoListSchema.parse(fixture("repos")).repos[0]?.privacy).toBe("no-train");
  });
  test("POST /tasks", () => {
    expect(SandboxTaskCreatedSchema.parse(fixture("task-created")).issue_url).toContain("/issues/");
  });
  test("POST /chat: the generated chat id matches the handler pattern", () => {
    expect(newChatId()).toMatch(CHAT_ID_PATTERN);
  });
});
