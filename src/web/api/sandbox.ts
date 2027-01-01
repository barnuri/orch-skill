import { z } from "zod";
import { parseSse } from "../pages/sandbox/sse";
import {
  AutoMergeAuditSchema,
  AutoMergeRevertSchema,
  AutoMergeTokenSchema,
  AutoMergeViewSchema,
  type AutoMergeAudit,
  type AutoMergeRevert,
  type AutoMergeToken,
  type AutoMergeView,
  SandboxAcceptedSchema,
  SandboxRepoAuditSchema,
  SandboxRepoScopeSchema,
  type SandboxRepoAudit,
  type SandboxRepoScope,
  type SandboxRepoScopeUpdate,
  SandboxOverviewSchema,
  SandboxWaitingSchema,
  SandboxMergePreviewSchema,
  SandboxMergeResultSchema,
  SandboxAutoMergeFlagSchema,
  type SandboxMergePreview,
  SandboxTestReposSchema,
  SandboxDismissFailedResultSchema,
  type SandboxTestRepos,
  type SandboxDismissFailedResult,
  SandboxGroupCreatedSchema,
  SandboxGroupListSchema,
  SandboxGroupSchema,
  SandboxRepoAccessPageSchema,
  SandboxRepoAccessSchema,
  SandboxRepoListSchema,
  SandboxTaskCreatedSchema,
  SandboxTaskListSchema,
  SandboxTaskSchema,
  taskItems,
  type SandboxChatMessage,
  type SandboxOverview,
  type SandboxWaiting,
  type SandboxGroup,
  type SandboxGroupCreated,
  type SandboxGroupTaskInput,
  type SandboxRepo,
  type SandboxRepoAccess,
  type SandboxRepoAccessPage,
  type SandboxTask,
  type SandboxTaskCreated,
  type SandboxTaskInput,
  type SandboxTaskState,
  type BudgetView,
  BudgetViewSchema,
  MatrixOptionsSchema,
  type MatrixOptions,
  SandboxStatsSchema,
  type SandboxStats,
  SplitSettingsSchema,
  SplitViewSchema,
  type SplitSettings,
  type SplitView,
} from "../../shared/dto/sandbox";
import { ResultsPageSchema, type ResultsPage, type SandboxResultsQuery } from "../../shared/dto/sandbox-results";
import type { SharedFolderInput, SharedFolderList, SharedFolderValidation } from "../../shared/dto/shared-folders";
import { SandboxLlmHubSchema, type SandboxLlmHub } from "../../shared/dto/sandbox-llm-hub";
import { InstallStatusSchema, type InstallStatus } from "../../shared/dto/sandbox-install";
import { RankingRefreshSchema, RankingSavedSchema, RankingSchema, RankingTestSchema, type Ranking, type RankingRefresh, type RankingSaved, type RankingTest } from "../../shared/dto/sandbox-ranking";
import { FreeKeyImportedSchema, FreeKeysSchema, FreeKeySavedSchema, SourceTestsSchema, type SourceTests, FreeKeyTestSchema, TaskTestSchema, type TaskTest, type FreeKeyImportInput, type FreeKeyImported, type FreeKeyInput, type FreeKeys, type FreeKeySaved, type FreeKeyTest } from "../../shared/dto/sandbox-free-keys";
import { AutoUpdateStatusSchema, UpdateStatusSchema, type AutoUpdateSettings, type AutoUpdateStatus, type UpdateInput, type UpdateStatus } from "../../shared/dto/sandbox-update";
import { api } from "./client";
import { hostApiBase, LOCAL_HOST, sandboxApiBase, selectedHostSnapshot } from "./hosts";
import type { ApiResult } from "./result";
import { getToken } from "./token";

function typed<T>(schema: unknown): z.ZodType<T> {
  return schema as z.ZodType<T>;
}

const taskSchema = typed<SandboxTask>(SandboxTaskSchema);
const listSchema = typed<z.infer<typeof SandboxTaskListSchema>>(SandboxTaskListSchema);
const repoListSchema = typed<z.infer<typeof SandboxRepoListSchema>>(SandboxRepoListSchema);
const repoAccessPageSchema = typed<SandboxRepoAccessPage>(SandboxRepoAccessPageSchema);
const repoAccessSchema = typed<SandboxRepoAccess>(SandboxRepoAccessSchema);
const createdSchema = typed<SandboxTaskCreated>(SandboxTaskCreatedSchema);
const waitingSchema = typed<SandboxWaiting>(SandboxWaitingSchema);
const overviewSchema = typed<SandboxOverview>(SandboxOverviewSchema);
const acceptedSchema = typed<Record<string, unknown>>(SandboxAcceptedSchema);

const groupSchema = typed<SandboxGroup>(SandboxGroupSchema);
const groupListSchema = typed<z.infer<typeof SandboxGroupListSchema>>(SandboxGroupListSchema);
const groupCreatedSchema = typed<SandboxGroupCreated>(SandboxGroupCreatedSchema);
const groupPath = (id: string): string => `${base()}/task-groups/${encodeURIComponent(id)}`;

const statsSchema = typed<SandboxStats>(SandboxStatsSchema);
const matrixOptionsSchema = typed<MatrixOptions>(MatrixOptionsSchema);
const budgetSchema = typed<BudgetView>(BudgetViewSchema);
const splitSchema = typed<SplitView>(SplitViewSchema);
const splitSettingsSchema = typed<SplitSettings>(SplitSettingsSchema);
const llmHubSchema = typed<SandboxLlmHub>(SandboxLlmHubSchema);
const installStatusSchema = typed<InstallStatus>(InstallStatusSchema);

const base = (): string => `${sandboxApiBase(selectedHostSnapshot().id)}/sandbox`;
const taskPath = (id: string): string => `${base()}/tasks/${encodeURIComponent(id)}`;

export interface TaskFilter {
  readonly state?: SandboxTaskState;
  readonly repo?: string;
}

/** The typed client of `/api/sandbox/*`. The dispatcher token never reaches the browser. */
export const sandboxApi = {
  mergePreview: (id: string): Promise<ApiResult<SandboxMergePreview>> => api.request("GET", `${taskPath(id)}/merge-preview`, typed<SandboxMergePreview>(SandboxMergePreviewSchema), { quiet: true }),
  mergePr: (id: string): Promise<ApiResult<{ merged: boolean; pr?: unknown }>> => api.request("POST", `${taskPath(id)}/merge`, typed<{ merged: boolean; pr?: unknown }>(SandboxMergeResultSchema), { body: {}, quiet: true }),
  setPrAutoMerge: (id: string, enabled: boolean): Promise<ApiResult<{ task_id: string; auto_merge_pr: boolean }>> => api.request("PUT", `${taskPath(id)}/automerge`, typed<{ task_id: string; auto_merge_pr: boolean }>(SandboxAutoMergeFlagSchema), { body: { enabled }, quiet: true }),
  async listTasks(filter: TaskFilter = {}): Promise<ApiResult<SandboxTask[]>> {
    const query = new URLSearchParams();
    if (filter.state !== undefined) query.set("state", filter.state);
    if (filter.repo !== undefined) query.set("repo", filter.repo);
    const suffix = query.toString();
    const result = await api.request("GET", `${base()}/tasks${suffix === "" ? "" : `?${suffix}`}`, listSchema, { quiet: true });
    return result.kind === "ok" ? { ...result, body: taskItems(result.body) } : result;
  },
  async listRepos(): Promise<ApiResult<SandboxRepo[]>> {
    const result = await api.request("GET", `${base()}/repos`, repoListSchema, { quiet: true });
    return result.kind === "ok" ? { ...result, body: result.body.repos } : result;
  },
  /** One page of every repository the dispatcher token reaches, with policy and allowed state. */
  listAccessibleRepos(query: { readonly q: string; readonly page: number; readonly allowedOnly: boolean }): Promise<ApiResult<SandboxRepoAccessPage>> {
    const params = new URLSearchParams({ page: String(query.page), per_page: "25" });
    if (query.q.trim() !== "") params.set("q", query.q.trim());
    if (query.allowedOnly) params.set("allowed", "1");
    return api.request("GET", `${base()}/repos/accessible?${params.toString()}`, repoAccessPageSchema, { quiet: true });
  },
  autoMerge: (): Promise<ApiResult<AutoMergeView>> => api.request("GET", `${base()}/automerge/`, typed<AutoMergeView>(AutoMergeViewSchema), { quiet: true }),
  autoMergeSettings: (patch: { global?: "allow" | "deny"; max_changed_lines?: number; max_files?: number; method?: "squash" | "merge" | "rebase" }): Promise<ApiResult<AutoMergeView>> => api.request("PUT", `${base()}/automerge/`, typed<AutoMergeView>(AutoMergeViewSchema), { body: patch }),
  autoMergeRule: (rule: { pattern: string; mode: "inherit" | "allow" | "deny"; max_changed_lines?: number; max_files?: number; method?: "squash" | "merge" | "rebase" }): Promise<ApiResult<AutoMergeView>> => api.request("POST", `${base()}/automerge/rule`, typed<AutoMergeView>(AutoMergeViewSchema), { body: rule }),
  autoMergeRemoveRule: (pattern: string): Promise<ApiResult<AutoMergeView>> => api.request("POST", `${base()}/automerge/rule/remove`, typed<AutoMergeView>(AutoMergeViewSchema), { body: { pattern } }),
  autoMergeStop: (): Promise<ApiResult<AutoMergeView>> => api.request("POST", `${base()}/automerge/stop`, typed<AutoMergeView>(AutoMergeViewSchema), { body: {} }),
  autoMergeResume: (): Promise<ApiResult<AutoMergeView>> => api.request("POST", `${base()}/automerge/resume`, typed<AutoMergeView>(AutoMergeViewSchema), { body: {} }),
  autoMergeAudit: (): Promise<ApiResult<AutoMergeAudit>> => api.request("GET", `${base()}/automerge/audit`, typed<AutoMergeAudit>(AutoMergeAuditSchema), { quiet: true }),
  autoMergeToken: (): Promise<ApiResult<AutoMergeToken>> => api.request("GET", `${base()}/automerge/token`, typed<AutoMergeToken>(AutoMergeTokenSchema), { quiet: true }),
  autoMergeRevert: (taskId: string): Promise<ApiResult<AutoMergeRevert>> => api.request("POST", `${base()}/automerge/revert`, typed<AutoMergeRevert>(AutoMergeRevertSchema), { body: { task_id: taskId } }),
  repoScope: (): Promise<ApiResult<SandboxRepoScope>> => api.request("GET", `${base()}/repos/scope`, typed<SandboxRepoScope>(SandboxRepoScopeSchema), { quiet: true }),
  saveRepoScope: (patch: SandboxRepoScopeUpdate): Promise<ApiResult<SandboxRepoScope>> => api.request("PUT", `${base()}/repos/scope`, typed<SandboxRepoScope>(SandboxRepoScopeSchema), { body: patch }),
  denyRepo: (repo: string): Promise<ApiResult<SandboxRepoScope>> => api.request("POST", `${base()}/repos/deny`, typed<SandboxRepoScope>(SandboxRepoScopeSchema), { body: { repo } }),
  undenyRepo: (repo: string): Promise<ApiResult<SandboxRepoScope>> => api.request("POST", `${base()}/repos/deny/remove`, typed<SandboxRepoScope>(SandboxRepoScopeSchema), { body: { repo } }),
  refreshRepoScope: (): Promise<ApiResult<SandboxRepoScope>> => api.request("POST", `${base()}/repos/refresh`, typed<SandboxRepoScope>(SandboxRepoScopeSchema), { body: {} }),
  repoAudit: (): Promise<ApiResult<SandboxRepoAudit>> => api.request("GET", `${base()}/repos/audit`, typed<SandboxRepoAudit>(SandboxRepoAuditSchema), { quiet: true }),
  allowRepo: (repo: string): Promise<ApiResult<SandboxRepoAccess>> => api.request("POST", `${base()}/repos/allowed`, repoAccessSchema, { body: { repo } }),
  disallowRepo: (repo: string): Promise<ApiResult<SandboxRepoAccess>> => api.request("POST", `${base()}/repos/allowed/remove`, repoAccessSchema, { body: { repo } }),
  /** Whether the in-cluster llm-hub UI answers on this host's loopback forward. Always asks this server, never a remote host. */
  harnessAvailability: (): Promise<ApiResult<{ harnesses: Record<string, { available: boolean; reason?: string }> }>> => api.request("GET", `${base()}/waiting/harness-availability`, typed<{ harnesses: Record<string, { available: boolean; reason?: string }> }>(z.object({ harnesses: z.record(z.string(), z.object({ available: z.boolean(), reason: z.string().optional() }).passthrough()) })), { quiet: true }),
  stats: (since: string | null, kind: string): Promise<ApiResult<SandboxStats>> => api.request("GET", `${base()}/stats?kind=${kind}${since === null ? "" : `&since=${encodeURIComponent(since)}`}`, statsSchema, { quiet: true }),
  /** Every matrix source with availability, quota state and wake time. */
  matrixOptions: (): Promise<ApiResult<MatrixOptions>> => api.request("GET", `${base()}/matrix/options`, matrixOptionsSchema, { quiet: true }),
  budget: (): Promise<ApiResult<BudgetView>> => api.request("GET", `${base()}/budget`, budgetSchema, { quiet: true }),
  /** Probes every native free model now; the answer is the refreshed budget view. */
  probeNatives: (): Promise<ApiResult<BudgetView>> => api.request("POST", `${base()}/budget/natives/probe`, budgetSchema, { body: {} }),
  /** The split of a task (plan, subtasks, sources). 404 when the task is not split. */
  split: (id: string): Promise<ApiResult<SplitView>> => api.request("GET", `${base()}/split/${encodeURIComponent(id)}`, splitSchema, { quiet: true }),
  startSplit: (id: string): Promise<ApiResult<SplitView>> => api.request("POST", `${base()}/split/${encodeURIComponent(id)}`, splitSchema, { body: {} }),
  approveSplit: (id: string): Promise<ApiResult<SplitView>> => api.request("POST", `${base()}/split/${encodeURIComponent(id)}/approve`, splitSchema, { body: {} }),
  splitSettings: (): Promise<ApiResult<SplitSettings>> => api.request("GET", `${base()}/split/settings`, splitSettingsSchema, { quiet: true }),
  saveSplitSettings: (patch: Partial<SplitSettings>): Promise<ApiResult<SplitSettings>> => api.request("PUT", `${base()}/split/settings`, splitSettingsSchema, { body: patch }),
  llmHub: (): Promise<ApiResult<SandboxLlmHub>> => api.request("GET", `${base()}/llm-hub`, llmHubSchema, { quiet: true }),
  /** The aggregate behind the Overview page. `offset` is the viewer's minutes ahead of UTC. */
  overview: (offset: number, includeTest = false): Promise<ApiResult<SandboxOverview>> => api.request("GET", `${base()}/overview?offset=${offset}${includeTest ? "&test=1" : ""}`, overviewSchema, { quiet: true }),
  /** Everything that waits for the owner, from one dispatcher pass. */
  waiting: (offset: number, includeTest = false, includeNotWanted = false): Promise<ApiResult<SandboxWaiting>> => api.request("GET", `${base()}/waiting?offset=${offset}${includeTest ? "&test=1" : ""}${includeNotWanted ? "&not_wanted=1" : ""}`, waitingSchema, { quiet: true }),
  /** Mark a row not wanted (or undo it). Persisted on the dispatcher. */
  setNotWanted: (id: string, notWanted: boolean): Promise<ApiResult<{ id: string; not_wanted: boolean }>> => api.request("POST", `${base()}/waiting/not-wanted`, z.object({ id: z.string(), not_wanted: z.boolean() }), { body: { id, not_wanted: notWanted } }),
  setNotWantedBulk: (ids: readonly string[], notWanted: boolean): Promise<ApiResult<{ ids: string[]; not_wanted: boolean }>> => api.request("POST", `${base()}/waiting/not-wanted/bulk`, z.object({ ids: z.array(z.string()), not_wanted: z.boolean() }), { body: { ids, not_wanted: notWanted } }),
  testRepos: (): Promise<ApiResult<SandboxTestRepos>> => api.request("GET", `${base()}/test-repos`, typed<SandboxTestRepos>(SandboxTestReposSchema), { quiet: true }),
  saveTestRepos: (patterns: readonly string[]): Promise<ApiResult<SandboxTestRepos>> => api.request("PUT", `${base()}/test-repos`, typed<SandboxTestRepos>(SandboxTestReposSchema), { body: { patterns } }),
  dismissTask: (id: string): Promise<ApiResult<SandboxTask>> => api.request("POST", `${taskPath(id)}/dismiss`, taskSchema, { body: {} }),
  undismissTask: (id: string): Promise<ApiResult<SandboxTask>> => api.request("POST", `${taskPath(id)}/undismiss`, taskSchema, { body: {} }),
  dismissFailed: (olderThanDays: number): Promise<ApiResult<SandboxDismissFailedResult>> =>
    api.request("POST", `${base()}/tasks/dismiss-failed`, typed<SandboxDismissFailedResult>(SandboxDismissFailedResultSchema), { body: { older_than_days: olderThanDays } }),
  /** One page of one Results tab: open PRs, merged commits or closed PRs, joined with GitHub by the dispatcher. */
  results: (query: SandboxResultsQuery): Promise<ApiResult<ResultsPage>> => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    return api.request("GET", `${base()}/results?${params.toString()}`, typed<ResultsPage>(ResultsPageSchema), { quiet: true });
  },
  getTask: (id: string): Promise<ApiResult<SandboxTask>> => api.request("GET", taskPath(id), taskSchema, { quiet: true }),
  createTask: (input: SandboxTaskInput): Promise<ApiResult<SandboxTaskCreated>> =>
    api.request("POST", `${base()}/tasks`, createdSchema, { body: input }),
  createTaskGroup: (input: SandboxGroupTaskInput): Promise<ApiResult<SandboxGroupCreated>> =>
    api.request("POST", `${base()}/tasks`, groupCreatedSchema, { body: input }),
  async listGroups(): Promise<ApiResult<SandboxGroup[]>> {
    const result = await api.request("GET", `${base()}/task-groups`, groupListSchema, { quiet: true });
    return result.kind === "ok" ? { ...result, body: result.body.groups } : result;
  },
  getGroup: (id: string): Promise<ApiResult<SandboxGroup>> => api.request("GET", groupPath(id), groupSchema, { quiet: true }),
  cancelGroup: (id: string, repo?: string): Promise<ApiResult<SandboxGroup>> =>
    api.request("POST", `${groupPath(id)}/cancel`, groupSchema, { body: repo === undefined ? {} : { repo } }),
  retryGroup: (id: string, repo?: string): Promise<ApiResult<SandboxGroup>> =>
    api.request("POST", `${groupPath(id)}/retry`, groupSchema, { body: repo === undefined ? {} : { repo } }),
  sendMessage: (id: string, text: string): Promise<ApiResult<Record<string, unknown>>> =>
    api.request("POST", `${taskPath(id)}/messages`, acceptedSchema, { body: { text } }),
  cancelTask: (id: string): Promise<ApiResult<Record<string, unknown>>> =>
    api.request("POST", `${taskPath(id)}/cancel`, acceptedSchema, { body: {} }),
  retryTask: (id: string): Promise<ApiResult<Record<string, unknown>>> =>
    api.request("POST", `${taskPath(id)}/retry`, acceptedSchema, { body: {} }),
  chatToTask: (chatId: string, title?: string): Promise<ApiResult<SandboxTaskCreated>> =>
    api.request("POST", `${base()}/chat/${encodeURIComponent(chatId)}/task`, createdSchema, {
      body: title === undefined ? {} : { title },
    }),
};

function authHeaders(json: boolean): Headers {
  const headers = new Headers({ Accept: "text/event-stream, text/plain, application/json" });
  const token = getToken();
  if (token !== null) headers.set("Authorization", `Bearer ${token}`);
  if (json) headers.set("Content-Type", "application/json");
  return headers;
}

export class SandboxStreamError extends Error {}

/** Reads a response body as text chunks. Throws SandboxStreamError with the server's message on a non-2xx. */
async function readStream(res: Response, onText: (chunk: string) => void): Promise<void> {
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === "string") message = body.error;
      else if (body.error !== null && typeof body.error === "object" && typeof (body.error as { message?: unknown }).message === "string") {
        message = (body.error as { message: string }).message;
      }
    } catch {
      // keep the HTTP status
    }
    throw new SandboxStreamError(message);
  }
  if (res.body === null) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) return;
    onText(next.value);
  }
}

/** Follows the Server-Sent Events of one task until the stream ends or `signal` aborts. */
export async function streamTaskEvents(id: string, onText: (chunk: string) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`${taskPath(id)}/events`, { headers: authHeaders(false), cache: "no-store", signal });
  await readStream(res, onText);
}

/** Posts a chat turn and streams the answer. Returns the chat id the dispatcher answered with. */
export async function streamChat(
  input: { readonly chat_id: string; readonly repo: string; readonly messages: readonly SandboxChatMessage[] },
  onText: (chunk: string) => void,
  signal: AbortSignal,
): Promise<string> {
  const res = await fetch(`${base()}/chat`, { method: "POST", headers: authHeaders(true), body: JSON.stringify(input), cache: "no-store", signal });
  if (!res.ok) return readStream(res, onText).then(() => input.chat_id);
  let chatId = input.chat_id;
  let buffer = "";
  const handle = (text: string): void => {
    const parsed = parseSse(buffer + text);
    buffer = parsed.rest;
    for (const event of parsed.events) {
      if (event.kind === "delta") onText(event.text);
      else if (event.kind === "error") throw new SandboxStreamError(event.text);
      else if (event.kind === "chat") chatId = chatIdOf(event.text) ?? chatId;
    }
  };
  await readStream(res, handle);
  handle("\n\n");
  return chatId;
}

function chatIdOf(data: string): string | undefined {
  try {
    const id = (JSON.parse(data) as { chat_id?: unknown }).chat_id;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

export type SharedFolderReply<T> =
  | { readonly kind: "ok"; readonly body: T }
  | { readonly kind: "rejected"; readonly body: SharedFolderValidation }
  | { readonly kind: "failed"; readonly message: string };

async function sharedFolderCall<T>(method: string, route: string, body?: unknown): Promise<SharedFolderReply<T>> {
  let res: Response;
  try {
    res = await fetch(`${base()}/shared-folders${route}`, {
      method,
      headers: authHeaders(body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    return { kind: "failed", message: "could not reach the dashboard" };
  }
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    return { kind: "failed", message: `HTTP ${res.status}` };
  }
  if (res.ok) return { kind: "ok", body: parsed as T };
  if (res.status === 422) return { kind: "rejected", body: parsed as SharedFolderValidation };
  const message = (parsed as { error?: unknown }).error;
  return { kind: "failed", message: typeof message === "string" ? message : `HTTP ${res.status}` };
}

/** Shared folders of the sandbox. A rejection (422) keeps every reason the validator found. */
export const sharedFoldersApi = {
  list: (): Promise<SharedFolderReply<SharedFolderList>> => sharedFolderCall("GET", ""),
  validate: (entry: SharedFolderInput): Promise<SharedFolderReply<SharedFolderValidation>> => sharedFolderCall("POST", "/validate", entry),
  add: (entry: SharedFolderInput): Promise<SharedFolderReply<SharedFolderValidation>> => sharedFolderCall("POST", "", entry),
  remove: (name: string): Promise<SharedFolderReply<Record<string, unknown>>> => sharedFolderCall("DELETE", `/${encodeURIComponent(name)}`),
};
const installerBase = (): string => `${base()}/installer`;

/** The typed client of `/api/sandbox/installer`. Only the owner reaches it. */
export const installerApi = {
  status: (): Promise<ApiResult<InstallStatus>> => api.request("GET", `${installerBase()}/status`, installStatusSchema, { quiet: true }),
  check: (): Promise<ApiResult<InstallStatus>> => api.request("POST", `${installerBase()}/check`, installStatusSchema, { body: {} }),
  apply: (planId: string): Promise<ApiResult<InstallStatus>> => api.request("POST", `${installerBase()}/apply`, installStatusSchema, { body: { planId } }),
};

/** Follows the install output from line `from` until the install ends or `signal` aborts. */
export async function streamInstallEvents(from: number, onText: (chunk: string) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`${installerBase()}/events?from=${from}`, { headers: authHeaders(false), cache: "no-store", signal });
  await readStream(res, onText);
}

const updateStatusSchema = typed<UpdateStatus>(UpdateStatusSchema);

/** The API base of the orch that runs the update: this server for the built-in sandbox host, the remote's own orch for `<remote>--agent-sandbox`. */
export function updateBase(hostId: string): string {
  return sandboxApiBase(hostId);
}

/** The typed client of `/api/sandbox/update`. Only the owner reaches it; an older remote answers 404. */
export const updateApi = {
  status: (hostId: string): Promise<ApiResult<UpdateStatus>> => api.request("GET", `${updateBase(hostId)}/sandbox/update/status`, updateStatusSchema, { quiet: true }),
  start: (hostId: string, input: UpdateInput): Promise<ApiResult<UpdateStatus>> => api.request("POST", `${updateBase(hostId)}/sandbox/update`, updateStatusSchema, { body: input }),
  auto: (hostId: string): Promise<ApiResult<AutoUpdateStatus>> => api.request("GET", `${updateBase(hostId)}/sandbox/update/auto`, autoStatusSchema, { quiet: true }),
  saveAuto: (hostId: string, input: AutoUpdateSettings): Promise<ApiResult<AutoUpdateStatus>> => api.request("PUT", `${updateBase(hostId)}/sandbox/update/auto`, autoStatusSchema, { body: input }),
};
const autoStatusSchema = typed<AutoUpdateStatus>(AutoUpdateStatusSchema);

const freeKeysSchema = typed<FreeKeys>(FreeKeysSchema);
const freeKeySavedSchema = typed<FreeKeySaved>(FreeKeySavedSchema);
const freeKeyImportedSchema = typed<FreeKeyImported>(FreeKeyImportedSchema);
const freeKeyTestSchema = typed<FreeKeyTest>(FreeKeyTestSchema);
const taskTestSchema = typed<TaskTest>(TaskTestSchema);
const sourceTestsSchema = typed<SourceTests>(SourceTestsSchema);

/** Task tests of harness and native sources (Setup > Models > Budget). Owner only. */
export const sourceTestsApi = {
  list: (hostId: string): Promise<ApiResult<SourceTests>> => api.request("GET", `${updateBase(hostId)}/sandbox/source-tests`, sourceTestsSchema, { quiet: true }),
  start: (hostId: string, source: string): Promise<ApiResult<TaskTest>> => api.request("POST", `${updateBase(hostId)}/sandbox/source-tests/${encodeURIComponent(source)}`, taskTestSchema, { quiet: true }),
};

/** The typed client of `/api/sandbox/free-keys`, on the orch of the machine that owns the sandbox (the same hop rule as the update panel). Only the owner reaches it. */
export const freeKeysApi = {
  taskTest: (hostId: string, provider: string): Promise<ApiResult<TaskTest>> => api.request("POST", `${updateBase(hostId)}/sandbox/free-keys/${encodeURIComponent(provider)}/task-test`, taskTestSchema, { quiet: true }),
  probe: (hostId: string, provider?: string): Promise<ApiResult<{ started: true }>> => api.request("POST", `${updateBase(hostId)}/sandbox/free-keys/${provider === undefined ? "probe" : `${encodeURIComponent(provider)}/probe`}`, z.object({ started: z.literal(true) }), { quiet: true }),
  test: (hostId: string, provider: string): Promise<ApiResult<FreeKeyTest>> => api.request("POST", `${updateBase(hostId)}/sandbox/free-keys/${encodeURIComponent(provider)}/test`, freeKeyTestSchema, { quiet: true }),
  setOrder: (hostId: string, order: readonly string[]): Promise<ApiResult<FreeKeys>> => api.request("PUT", `${updateBase(hostId)}/sandbox/free-keys-order`, freeKeysSchema, { body: { order } }),
  importKeys: (hostId: string, input: FreeKeyImportInput): Promise<ApiResult<FreeKeyImported>> => api.request("POST", `${updateBase(hostId)}/sandbox/free-keys/import`, freeKeyImportedSchema, { body: input }),
  list: (hostId: string): Promise<ApiResult<FreeKeys>> => api.request("GET", `${updateBase(hostId)}/sandbox/free-keys`, freeKeysSchema, { quiet: true }),
  save: (hostId: string, provider: string, input: FreeKeyInput): Promise<ApiResult<FreeKeySaved>> => api.request("PUT", `${updateBase(hostId)}/sandbox/free-keys/${encodeURIComponent(provider)}`, freeKeySavedSchema, { body: input }),
  remove: (hostId: string, provider: string, last4: string): Promise<ApiResult<FreeKeySaved>> => api.request("DELETE", `${updateBase(hostId)}/sandbox/free-keys/${encodeURIComponent(provider)}/${encodeURIComponent(last4)}`, freeKeySavedSchema),
  setEnabled: (hostId: string, provider: string, last4: string, enabled: boolean): Promise<ApiResult<FreeKeySaved>> => api.request("PATCH", `${updateBase(hostId)}/sandbox/free-keys/${encodeURIComponent(provider)}/${encodeURIComponent(last4)}`, freeKeySavedSchema, { body: { enabled } }),
};

const rankingSchema = typed<Ranking>(RankingSchema);
const rankingSavedSchema = typed<RankingSaved>(RankingSavedSchema);
const rankingTestSchema = typed<RankingTest>(RankingTestSchema);
const rankingRefreshSchema = typed<RankingRefresh>(RankingRefreshSchema);

/** The typed client of `/api/sandbox/ranking`, on the orch of the machine that owns the sandbox. Only the owner reaches it. A key or export leaves in the body and is never returned. */
const setupItemsSchema = z.object({ items: z.array(z.object({ id: z.string(), status: z.enum(["ok", "missing", "unknown"]), detail: z.string(), checked_at: z.string() })) });

const credentialRunSchema = z.object({ id: z.string(), provider: z.string(), status: z.enum(["running", "needs-you", "done", "failed"]), step: z.string(), need: z.object({ kind: z.string(), prompt: z.string(), input: z.boolean() }).nullable(), saved: z.string().nullable(), error: z.string().nullable(), started_at: z.string(), updated_at: z.string() });
export type CredentialRun = z.infer<typeof credentialRunSchema>;
const credentialRunsSchema = z.object({ runs: z.array(credentialRunSchema), accounts: z.array(z.string()), auto: z.boolean() });
export type CredentialRuns = z.infer<typeof credentialRunsSchema>;

/** Owner setup items: one status per key, login and host prerequisite. No value is returned. */
export const setupItemsApi = {
  list: (hostId: string): Promise<ApiResult<z.infer<typeof setupItemsSchema>>> => api.request("GET", `${updateBase(hostId)}/sandbox/setup-items`, setupItemsSchema, { quiet: true }),
  runs: (hostId: string): Promise<ApiResult<CredentialRuns>> => api.request("GET", `${updateBase(hostId)}/sandbox/setup-items/runs`, credentialRunsSchema, { quiet: true }),
  getKey: (hostId: string, id: string, device: { url?: string; code?: string } = {}): Promise<ApiResult<CredentialRun>> => api.request("POST", `${updateBase(hostId)}/sandbox/setup-items/${encodeURIComponent(id)}/get-key`, credentialRunSchema, { body: device }),
  answer: (hostId: string, run: string, value: string): Promise<ApiResult<{ ok: boolean }>> => api.request("POST", `${updateBase(hostId)}/sandbox/setup-items/runs/${encodeURIComponent(run)}/answer`, z.object({ ok: z.boolean() }), { body: { value } }),
  auto: (hostId: string, body: { enabled?: boolean; run?: boolean }): Promise<ApiResult<{ auto: boolean; started: CredentialRun[] }>> => api.request("POST", `${updateBase(hostId)}/sandbox/setup-items/auto`, z.object({ auto: z.boolean(), started: z.array(credentialRunSchema) }), { body }),
};

export const rankingApi = {
  list: (hostId: string): Promise<ApiResult<Ranking>> => api.request("GET", `${updateBase(hostId)}/sandbox/ranking`, rankingSchema, { quiet: true }),
  refresh: (hostId: string): Promise<ApiResult<RankingRefresh>> => api.request("POST", `${updateBase(hostId)}/sandbox/ranking/refresh`, rankingRefreshSchema),
  test: (hostId: string, id: string): Promise<ApiResult<RankingTest>> => api.request("POST", `${updateBase(hostId)}/sandbox/ranking/${encodeURIComponent(id)}/test`, rankingTestSchema, { quiet: true }),
  saveKey: (hostId: string, id: string, key: string): Promise<ApiResult<RankingSaved>> => api.request("PUT", `${updateBase(hostId)}/sandbox/ranking/${encodeURIComponent(id)}/key`, rankingSavedSchema, { body: { key } }),
  saveExport: (hostId: string, id: string, text: string): Promise<ApiResult<RankingSaved>> => api.request("PUT", `${updateBase(hostId)}/sandbox/ranking/${encodeURIComponent(id)}/export`, rankingSavedSchema, { body: { text } }),
  removeStored: (hostId: string, id: string): Promise<ApiResult<RankingSaved>> => api.request("DELETE", `${updateBase(hostId)}/sandbox/ranking/${encodeURIComponent(id)}/stored`, rankingSavedSchema),
};
