import { Body, Controller, Get, Param, Post, Put, Query, Response as ResponseSchema } from "@barnuri/hono-decorators";
import { z } from "zod";

import { ErrorDto } from "../../../shared/dto/common";
import {
  BudgetViewSchema,
  MatrixOptionsSchema,
  SandboxStatsQuerySchema,
  SandboxStatsSchema,
  SandboxAcceptedSchema,
  SandboxChatInputSchema,
  SandboxChatTaskInputSchema,
  SandboxGroupActionInputSchema,
  SandboxGroupCreatedSchema,
  SandboxGroupIdParamsSchema,
  SandboxGroupListSchema,
  SandboxGroupSchema,
  SandboxGroupTaskInputSchema,
  SandboxMessageInputSchema,
  SandboxNotWantedBulkInputSchema,
  SandboxNotWantedInputSchema,
  SandboxWaitingQuerySchema,
  SandboxOverviewQuerySchema,
  SandboxOverviewSchema,
  SandboxRepoListSchema,
  SandboxTaskCreatedSchema,
  SandboxTaskIdParamsSchema,
  SandboxTaskInputSchema,
  SandboxTaskListSchema,
  SandboxTaskQuerySchema,
  SandboxTaskSchema,
  SandboxWaitingSchema,
  SplitApproveInputSchema,
  SplitSettingsPatchSchema,
  SplitSettingsSchema,
  SplitViewSchema,
} from "../../../shared/dto/sandbox";
import { ResultsPageSchema, SandboxResultsQuerySchema } from "../../../shared/dto/sandbox-results";
import { forwardToDispatcher } from "../../sandbox/proxy";
import type { ServerContext } from "../../types/server-context";
import type { ApiContext } from "../pipeline";
import { valid } from "./support";

const NOT_CONFIGURED = "No agent-sandbox status source or token on this server.";
const UNREACHABLE = "The agent-sandbox dispatcher did not answer.";

/**
 * Forwards task and chat requests to the agent-sandbox dispatcher. The dispatcher token comes from
 * the server environment and never reaches the browser. A remote host is reached through
 * `/api/remote/{id}/sandbox/...`, which lands on this controller of that host.
 */
@Controller({ path: "/api/sandbox", tags: ["sandbox"] })
export class SandboxController {
  constructor(private readonly ctx: ServerContext) {}

  @Get("/repos", { summary: "List sandbox repositories", description: "The dispatcher allow-list with the privacy default of each repository." })
  @ResponseSchema(SandboxRepoListSchema, { description: "Repositories." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  repos(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/repos");
  }

  @Get("/overview", { summary: "Sandbox overview", description: "Needs-you items, running tasks, the last 7 days and the guardrail counts, aggregated by the dispatcher. `offset` is the viewer's minutes ahead of UTC." })
  @Query(SandboxOverviewQuerySchema)
  @ResponseSchema(SandboxOverviewSchema, { description: "The overview." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  overview(c: ApiContext): Promise<Response> {
    const { offset } = valid<{ offset?: number }>(c, "query");
    return this.forward(c, "GET", `/overview${offset === undefined ? "" : `?offset=${offset}`}`);
  }

  @Get("/results", { summary: "Sandbox results", description: "What the sandbox produced: open pull requests, commits on default branches from merged PRs, and closed PRs. The dispatcher joins its tasks with GitHub; the token never leaves it." })
  @Query(SandboxResultsQuerySchema)
  @ResponseSchema(ResultsPageSchema, { description: "One page of one tab, with the counts of all three tabs." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  results(c: ApiContext): Promise<Response> {
    const query = valid<Record<string, string | number | undefined>>(c, "query");
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== "") params.set(key, String(value));
    }
    const suffix = params.toString();
    return this.forward(c, "GET", `/results${suffix === "" ? "" : `?${suffix}`}`);
  }

  @Get("/waiting", { summary: "Everything that waits for the owner", description: "Pull requests, failed tasks, questions, missing logins and keys, pending policy decisions and quota waits, newest first, from one dispatcher pass. Same query as the overview: `offset` and `test`." })
  @Query(SandboxWaitingQuerySchema)
  @ResponseSchema(SandboxWaitingSchema, { description: "The waiting list." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  waiting(c: ApiContext): Promise<Response> {
    const { offset, test, not_wanted } = valid<{ offset?: number; test?: "0" | "1"; not_wanted?: "0" | "1" }>(c, "query");
    const params = new URLSearchParams();
    if (offset !== undefined) params.set("offset", String(offset));
    if (not_wanted !== undefined) params.set("not_wanted", not_wanted);
    if (test !== undefined) params.set("test", test);
    const suffix = params.toString();
    return this.forward(c, "GET", `/waiting${suffix === "" ? "" : `?${suffix}`}`);
  }

  @Get("/waiting/login-status", { summary: "Harness logins in the sandbox volume", description: "Per harness: whether the harness-logins volume holds a login. Booleans only." })
  @ResponseSchema(z.object({ logins: z.record(z.string(), z.boolean()) }), { description: "Booleans per harness." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  loginStatus(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/waiting/login-status");
  }

  @Get("/waiting/harness-availability", { summary: "Harness availability in the sandbox", description: "Per harness: whether its binary is in the worker image and its login or key is present, with the reason when not." })
  @ResponseSchema(z.object({ harnesses: z.record(z.string(), z.object({ available: z.boolean(), reason: z.string().optional() }).passthrough()) }), { description: "Availability per harness." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  harnessAvailability(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/waiting/harness-availability");
  }

  @Post("/waiting/not-wanted", { summary: "Mark a row not wanted", description: "Persisted on the dispatcher. `not_wanted: false` undoes it." })
  @Body(SandboxNotWantedInputSchema)
  @ResponseSchema(z.object({ id: z.string(), not_wanted: z.boolean() }), { description: "The new state." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  notWanted(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/waiting/not-wanted", valid(c, "json"));
  }

  @Post("/waiting/not-wanted/bulk", { summary: "Mark many rows not wanted", description: "Persisted on the dispatcher. `not_wanted: false` undoes the batch." })
  @Body(SandboxNotWantedBulkInputSchema)
  @ResponseSchema(z.object({ ids: z.array(z.string()), not_wanted: z.boolean() }), { description: "The new state." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  notWantedBulk(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/waiting/not-wanted/bulk", valid(c, "json"));
  }

  @Get("/matrix/options", { summary: "Matrix options", description: "Every matrix source (source, harness, model, kind free|harness|paid, available, reason, quota state, wake time), judged by the same code the matrix uses. Ultracode runs a task on every available one." })
  @ResponseSchema(MatrixOptionsSchema, { description: "The matrix options." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  matrixOptions(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/matrix/options");
  }

  @Get("/budget", { summary: "Sandbox budget", description: "Every model source with its used and limit per window, its state and the selection chain." })
  @ResponseSchema(BudgetViewSchema, { description: "The budget view." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  budget(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/budget");
  }

  @Get("/stats", { summary: "Sandbox stats", description: "Per model, harness and source: tasks, attempts, success rate, failure classes, durations, tokens and matrix winners, from the dispatcher's stored data. `since` is an ISO time, `kind` is all, task, matrix or split." })
  @Query(SandboxStatsQuerySchema)
  @ResponseSchema(SandboxStatsSchema, { description: "The stats view." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  stats(c: ApiContext): Promise<Response> {
    const { since, kind } = valid<{ since?: string; kind?: string }>(c, "query");
    const query = new URLSearchParams();
    if (since !== undefined) query.set("since", since);
    if (kind !== undefined) query.set("kind", kind);
    const text = query.toString();
    return this.forward(c, "GET", `/stats${text === "" ? "" : `?${text}`}`);
  }

  @Post("/budget/natives/probe", { summary: "Probe native models now", description: "Runs one tiny request against every free opencode and Kilo model and returns the refreshed budget view." })
  @ResponseSchema(BudgetViewSchema, { description: "The budget view after the probe." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  probeNatives(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/budget/natives/probe", {});
  }

  @Get("/split/settings", { summary: "Split settings", description: "Workers that run at once, the size above which a task is split by itself, the token budget and the subtask limit." })
  @ResponseSchema(SplitSettingsSchema, { description: "The settings." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  splitSettings(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/split/settings");
  }

  @Put("/split/settings", { summary: "Change split settings", description: "Changes the given settings. `worker_limit` takes effect on the next scheduling pass." })
  @Body(SplitSettingsPatchSchema)
  @ResponseSchema(SplitSettingsSchema, { description: "The settings after the change." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  splitSettingsUpdate(c: ApiContext): Promise<Response> {
    return this.forward(c, "PUT", "/split/settings", valid(c, "json"));
  }

  @Get("/split/{id}", { summary: "Read the split of a task", description: "The plan, the subtasks with source, tokens and time, and the pull request." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SplitViewSchema, { description: "The split." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "The task is not split." })
  splitRead(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/split/${this.taskId(c)}`);
  }

  @Post("/split/{id}", { summary: "Split a queued task", description: "Plans the task into parallel subtasks. Only a queued task that is not a subtask can be split." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SplitViewSchema, { description: "The split, in planning." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The task cannot be split." })
  splitStart(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/split/${this.taskId(c)}`);
  }

  @Post("/split/{id}/approve", { summary: "Approve a plan", description: "Starts the subtasks of a plan that waits for review. A body with `plan` replaces the plan first." })
  @Param(SandboxTaskIdParamsSchema)
  @Body(SplitApproveInputSchema)
  @ResponseSchema(SplitViewSchema, { description: "The split, running." })
  @ResponseSchema(ErrorDto.schema, { status: 409, description: "The plan is not waiting for approval." })
  splitApprove(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/split/${this.taskId(c)}/approve`, valid(c, "json"));
  }

  @Get("/tasks", { summary: "List sandbox tasks", description: "Lists agent-sandbox tasks, optionally by state and repository." })
  @Query(SandboxTaskQuerySchema)
  @ResponseSchema(SandboxTaskListSchema, { description: "Tasks." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  list(c: ApiContext): Promise<Response> {
    const query = valid<Record<string, string | undefined>>(c, "query");
    const params = new URLSearchParams();
    for (const key of ["state", "repo"]) {
      const value = query[key];
      if (value !== undefined) params.set(key, value);
    }
    const suffix = params.toString();
    return this.forward(c, "GET", `/tasks${suffix === "" ? "" : `?${suffix}`}`);
  }

  @Post("/tasks", { summary: "Create a sandbox task", description: "Creates a GitHub issue labelled agent:task through the dispatcher." })
  @Body(z.union([SandboxTaskInputSchema, SandboxGroupTaskInputSchema]))
  @ResponseSchema(SandboxTaskCreatedSchema, { status: 201, description: "Created task, or the created group when the body has repos." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  create(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/tasks", valid(c, "json"));
  }

  @Get("/task-groups", { summary: "List multi-repo task groups", description: "Groups newest first, each with one child per repository." })
  @ResponseSchema(SandboxGroupListSchema, { description: "Groups." })
  @ResponseSchema(ErrorDto.schema, { status: 503, description: NOT_CONFIGURED })
  @ResponseSchema(ErrorDto.schema, { status: 502, description: UNREACHABLE })
  groups(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", "/task-groups");
  }

  @Get("/task-groups/{id}", { summary: "Read one task group", description: "Reads one group with its children." })
  @Param(SandboxGroupIdParamsSchema)
  @ResponseSchema(SandboxGroupSchema, { description: "The group." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such group." })
  group(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/task-groups/${this.taskId(c)}`);
  }

  @Post("/task-groups/{id}/cancel", { summary: "Cancel a task group", description: "Cancels queued and running children: one repository, or all." })
  @Param(SandboxGroupIdParamsSchema)
  @Body(SandboxGroupActionInputSchema)
  @ResponseSchema(SandboxGroupSchema, { description: "The group after the cancel." })
  cancelGroup(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/task-groups/${this.taskId(c)}/cancel`, valid(c, "json"));
  }

  @Post("/task-groups/{id}/retry", { summary: "Retry a task group", description: "Retries failed and cancelled children: one repository, or all." })
  @Param(SandboxGroupIdParamsSchema)
  @Body(SandboxGroupActionInputSchema)
  @ResponseSchema(SandboxGroupSchema, { description: "The group after the retry." })
  retryGroup(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/task-groups/${this.taskId(c)}/retry`, valid(c, "json"));
  }

  @Get("/tasks/{id}", { summary: "Read one sandbox task", description: "Reads one task from the dispatcher." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SandboxTaskSchema, { description: "The task." })
  @ResponseSchema(ErrorDto.schema, { status: 404, description: "No such task." })
  read(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/tasks/${this.taskId(c)}`);
  }

  @Get("/tasks/{id}/events", {
    summary: "Follow a sandbox task",
    description: "Server-Sent Events: state changes and the last worker log lines, with secrets redacted by the dispatcher.",
  })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(z.string(), { description: "An event stream." })
  events(c: ApiContext): Promise<Response> {
    return this.forward(c, "GET", `/tasks/${this.taskId(c)}/events`);
  }

  @Post("/tasks/{id}/messages", { summary: "Continue a sandbox task", description: "Acts like an owner comment: starts another attempt on the same branch." })
  @Param(SandboxTaskIdParamsSchema)
  @Body(SandboxMessageInputSchema)
  @ResponseSchema(SandboxAcceptedSchema, { description: "Message accepted." })
  message(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/tasks/${this.taskId(c)}/messages`, valid(c, "json"));
  }

  @Post("/tasks/{id}/cancel", { summary: "Cancel a sandbox task", description: "Stops the worker of a task." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SandboxAcceptedSchema, { description: "Cancel accepted." })
  cancel(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/tasks/${this.taskId(c)}/cancel`);
  }

  @Post("/tasks/{id}/retry", { summary: "Retry a sandbox task", description: "Queues another attempt of a failed or cancelled task." })
  @Param(SandboxTaskIdParamsSchema)
  @ResponseSchema(SandboxAcceptedSchema, { description: "Retry accepted." })
  retry(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/tasks/${this.taskId(c)}/retry`);
  }

  @Post("/chat", { summary: "Chat with a read-only repo worker", description: "Streams an answer from a read-only chat worker. The worker cannot push." })
  @Body(SandboxChatInputSchema)
  @ResponseSchema(z.string(), { description: "A streamed answer." })
  chat(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", "/chat", valid(c, "json"));
  }

  @Post("/chat/{id}/task", { summary: "Create a task from a chat", description: "Turns the chat into a task body and creates it like a new task." })
  @Param(SandboxTaskIdParamsSchema)
  @Body(SandboxChatTaskInputSchema)
  @ResponseSchema(SandboxTaskCreatedSchema, { status: 201, description: "Created task." })
  chatTask(c: ApiContext): Promise<Response> {
    return this.forward(c, "POST", `/chat/${this.taskId(c)}/task`, valid(c, "json"));
  }

  private taskId(c: ApiContext): string {
    return encodeURIComponent(valid<{ id: string }>(c, "param").id);
  }

  private forward(c: ApiContext, method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<Response> {
    return forwardToDispatcher({
      home: this.ctx.paths.home,
      method,
      path,
      ...(body === undefined ? {} : { body }),
      signal: c.req.raw.signal,
    });
  }
}
