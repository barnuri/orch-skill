import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { streamChat } from "../../web/api/sandbox";
import { newChatId } from "../../web/pages/sandbox/chat-id";
import { ResultsPageSchema } from "../../shared/dto/sandbox-results";
import { SandboxStatsSchema, SplitSettingsSchema, SplitViewSchema, BudgetViewSchema, MatrixOptionsSchema, CHAT_ID_PATTERN, SandboxOverviewSchema, SandboxWaitingSchema, SandboxRepoAccessPageSchema, SandboxRepoAccessSchema, SandboxRepoListSchema,
  SandboxRepoScopeSchema, SandboxTestReposSchema, SandboxDismissFailedResultSchema, SandboxTaskSchema,
  SandboxRepoAuditSchema, SandboxTaskCreatedSchema, SandboxTaskListSchema, taskItems } from "../../shared/dto/sandbox";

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
  test("GET /results, three tabs", () => {
    expect(ResultsPageSchema.parse(fixture("results-prs")).items[0]?.state).toBe("open");
    const commits = ResultsPageSchema.parse(fixture("results-commits"));
    expect(commits.items[0]?.commit?.short).toBe("0123456");
    expect(commits.items[0]?.origin.chat_id).toBe("abcd1234-ef56");
    expect(ResultsPageSchema.parse(fixture("results-closed")).items[0]?.commit).toBeNull();
  });
  test("GET /stats", () => {
    expect(SandboxStatsSchema.parse(fixture("stats-empty")).models).toEqual([]);
  });
  test("GET /matrix/options", () => {
    const view = MatrixOptionsSchema.parse(fixture("matrix-options"));
    expect(view.options.some((option) => !option.available)).toBe(true);
  });
  test("GET /budget", () => {
    const view = BudgetViewSchema.parse(fixture("budget"));
    expect(view.sources.length).toBeGreaterThan(0);
  });
  test("GET /split/{id} and /split/settings", () => {
    const view = SplitViewSchema.parse(fixture("split-view"));
    expect(view.state).toBe("awaiting-approval");
    expect(view.plan?.subtasks.length).toBe(2);
    expect(SplitSettingsSchema.parse(fixture("split-settings")).worker_limit).toBe(3);
  });
  test("GET /repos", () => {
    expect(SandboxRepoListSchema.parse(fixture("repos")).repos[0]?.privacy).toBe("no-train");
  });
  test("GET /repos/accessible, POST /repos/allowed and /repos/allowed/remove", () => {
    const page = SandboxRepoAccessPageSchema.parse(fixture("repos-accessible"));
    expect(page.total).toBe(3);
    expect(page.repos[0]?.privacy).toBe("no-train");
    expect(SandboxRepoAccessSchema.parse(fixture("repo-allowed")).allowed).toBe(true);
    expect(SandboxRepoAccessSchema.parse(fixture("repo-removed")).allowed).toBe(false);
  });
  test("GET/PUT /repos/scope, /repos/deny, /repos/audit", () => {
    expect(SandboxRepoScopeSchema.parse(fixture("repos-scope")).mode).toBe("token");
    expect(SandboxRepoScopeSchema.parse(fixture("repos-scope-denied")).deny.length).toBeGreaterThan(0);
    expect(SandboxRepoScopeSchema.parse(fixture("repos-scope-updated")).allow).toEqual(["barnuri/*"]);
    expect(SandboxRepoAuditSchema.parse(fixture("repos-audit")).repos).toEqual([]);
  });
  test("GET /overview live shape with merged_by_sandbox: 1 and hidden", () => {
    const overview = SandboxOverviewSchema.parse(fixture("overview-live-merged"));
    expect(overview.pull_requests.merged_by_sandbox).toBe(1);
    expect(overview.hidden).toEqual({ test_repo_pull_requests: 9, test_repo_failed: 56 });
  });

  test("GET /waiting", () => {
    const waiting = SandboxWaitingSchema.parse(fixture("waiting"));
    expect(waiting.count).toBe(1);
    expect(waiting.rows[0]?.kind).toBe("pull_request");
  });
  test("GET /overview", () => {
    const overview = SandboxOverviewSchema.parse(fixture("overview"));
    expect(overview.week.days).toHaveLength(7);
    expect(overview.pull_requests.merged_by_sandbox).toBe(0);
  });
  test("test repos, dismiss and dismiss-failed", () => {
    expect(SandboxTestReposSchema.parse(fixture("test-repos-saved")).configured).toBe(true);
    expect(SandboxTestReposSchema.parse(fixture("test-repos-empty")).patterns).toEqual([]);
    expect(SandboxTaskSchema.parse(fixture("task-dismissed")).dismissed).not.toBeNull();
    expect(SandboxDismissFailedResultSchema.parse(fixture("dismiss-failed")).dismissed).toBeGreaterThanOrEqual(0);
  });
  test("POST /tasks", () => {
    expect(SandboxTaskCreatedSchema.parse(fixture("task-created")).issue_url).toContain("/issues/");
  });
  test("POST /chat: the generated chat id matches the handler pattern", () => {
    expect(newChatId()).toMatch(CHAT_ID_PATTERN);
  });
  test("POST /chat: the client reads the real SSE stream", async () => {
    const sse = (fixture("chat-stream") as { sse: string }).sse;
    const fake = globalThis.fetch;
    globalThis.fetch = (async () => new Response(sse, { headers: { "content-type": "text/event-stream" } })) as unknown as typeof fetch;
    try {
      const chunks: string[] = [];
      const id = await streamChat({ chat_id: "c-00000000", repo: "a/b", messages: [{ role: "user", content: "hi" }] }, (c) => chunks.push(c), new AbortController().signal);
      expect(chunks.join("")).toBe("hello world");
      expect(id).toBe("c-11111111-1111-4111-8111-111111111111");
    } finally {
      globalThis.fetch = fake;
    }
  });
  test("POST /chat: an error event and an error body show the message", async () => {
    const fake = globalThis.fetch;
    const input = { chat_id: "c-00000000", repo: "a/b", messages: [{ role: "user" as const, content: "hi" }] };
    try {
      globalThis.fetch = (async () => new Response('event: error\ndata: {"code":"upstream_failed","message":"the chat worker failed"}\n\n')) as unknown as typeof fetch;
      await expect(streamChat(input, () => {}, new AbortController().signal)).rejects.toThrow("the chat worker failed");
      globalThis.fetch = (async () => Response.json({ error: { code: "validation_failed", message: "request is invalid" } }, { status: 400 })) as unknown as typeof fetch;
      await expect(streamChat(input, () => {}, new AbortController().signal)).rejects.toThrow("request is invalid");
    } finally {
      globalThis.fetch = fake;
    }
  });
});

describe("auto_merge on results", () => {
  test("every fixture item carries the auto_merge field", () => {
    for (const name of ["results-prs", "results-commits", "results-closed"]) {
      for (const item of ResultsPageSchema.parse(fixture(name)).items) expect(item.auto_merge).toBeNull();
    }
  });
});
