import { CapabilitiesDto } from "../../shared/dto/capabilities";
import { ServerInfoDto } from "../../shared/dto/server-info";
import { OrchStatsSchema, type OrchStats } from "../../shared/dto/orch-stats";
import { HubRankingsSchema, type HubRankingsDto } from "../../shared/dto/hub-rankings";
import { DashboardHealthSummaryDto, StatusSourcesEnvelopeDto } from "../../shared/dto/health";
import type { DashboardHealthSummary, StatusSourcesEnvelope } from "../../shared/types/health";
import { IntakeResultDto } from "../../shared/dto/intake";
import {
  GitHubAppStatusDto,
  GitHubDeviceFlowStartDto,
  GitHubInstallationsEnvelopeDto,
  GitHubManifestStartDto,
  GitHubRepositoriesEnvelopeDto,
  GitHubRulesetPlanDto,
  GitHubTokenValidationDto,
} from "../../shared/dto/github";
import type {
  GitHubAppStatus,
  GitHubDeviceFlowStart,
  GitHubInstallation,
  GitHubManifestStart,
  GitHubRepositoriesEnvelope,
  GitHubRulesetPlanResult,
} from "../../shared/types/github";
import type { GitHubTokenValidation } from "../../shared/types/github-token";
import type { IntakeInput, IntakeResult } from "../../shared/types/intake";
import { z } from "zod";
import { ActiveEnvelopeDto } from "../../shared/dto/active";
import { BuildInfoDto, DeployHistoryDto, RestartAcceptedDto } from "../../shared/dto/build";
import type { BuildInfo, DeployHistory } from "../../shared/types/build-info";
import { OkDto } from "../../shared/dto/common";
import { LoginStatusDto } from "../../shared/dto/logins";
import { HarnessesEnvelopeDto, RunVerifyEnvelopeDto } from "../../shared/dto/runs";
import { UsageResultDto } from "../../shared/dto/usage";
import type { UsageChoice } from "../../shared/profile-usage";
import {
  ScheduleCreatedDto,
  ScheduleLogDto,
  SchedulePreviewDto,
  SchedulesEnvelopeDto,
} from "../../shared/dto/schedule";
import type { ApiError } from "../../shared/types/api-error";
import type { DocumentKind } from "../../shared/types/document-kind";
import type { Lesson } from "../../../skills/orch/core/lessons";
import type { LearningArchiveEntryDto } from "../../shared/dto/learning-archive";
import type { ActiveEnvelope } from "../../shared/types/active-envelope";
import type { HarnessesEnvelope, HarnessLoginStatus } from "../../shared/types/harness-status";
import {
  jobChatSchema,
  jobLogSchema,
  nodeActivitySchema,
  runMessagesSchema,
  runNodeSchema,
  runSchema,
  runsSchema,
} from "../runs/schemas";
import type { ScheduleEdit, ScheduleInput, SchedulesEnvelope } from "../../shared/types/schedule";
import { apiBase, sandboxApiBase, selectedHostSnapshot } from "./hosts";
import type { ApiResult } from "./result";
import {
  errorSchema,
  memoryEnvelopeSchema,
  profilesEnvelopeSchema,
  putOkSchema,
  sanitySchema,
  suggestionApplySchema,
  suggestionsEnvelopeSchema,
} from "./schemas";
import type { LoadedEnvelope } from "./schemas";
import { connection } from "./status";
import type { StatusStore } from "./status";
import { getToken } from "./token";

type Method = "GET" | "PUT" | "POST" | "PATCH" | "DELETE";

interface RequestOptions {
  etag?: string | null;
  ifMatch?: string;
  body?: unknown;
  /** A failure must not turn the freshness dot red (side fetches may 4xx on purpose); a success still counts as live. */
  quiet?: boolean;
  /** Ends a GET sooner than GET_TIMEOUT_MS: for small calls that gate a page. */
  timeoutMs?: number;
}

/**
 * The DTO schemas validate at runtime, but zod infers array fields of a decorated DTO as `{}`; the
 * shared plain types (src/shared/types) are the compile-time contract, so the schema is narrowed to
 * them here. One cast per DTO, and each is exercised by the client tests against real payloads.
 */
function typed<T>(schema: unknown): z.ZodType<T> {
  return schema as z.ZodType<T>;
}

const activeSchema = typed<ActiveEnvelope>(ActiveEnvelopeDto.schema);
const buildSchema = typed<BuildInfo>(BuildInfoDto.schema);
const deployHistorySchema = typed<DeployHistory>(DeployHistoryDto.schema);
const capabilitiesSchema = typed<CapabilitiesDto>(CapabilitiesDto.schema);
const serverInfoSchema = typed<ServerInfoDto>(ServerInfoDto.schema);
const orchStatsSchema = typed<OrchStats>(OrchStatsSchema);
const hubRankingsSchema = typed<HubRankingsDto>(HubRankingsSchema);
const restartSchema = typed<RestartAcceptedDto>(RestartAcceptedDto.schema);
const schedulesSchema = typed<SchedulesEnvelope>(SchedulesEnvelopeDto.schema);
const harnessesSchema = typed<HarnessesEnvelope>(HarnessesEnvelopeDto.schema);
const usageSchema = typed<UsageResultDto>(UsageResultDto.schema);
const dashboardHealthSchema = typed<DashboardHealthSummary>(DashboardHealthSummaryDto.schema);
const statusSourcesSchema = typed<StatusSourcesEnvelope>(StatusSourcesEnvelopeDto.schema);
const intakeResultSchema = typed<IntakeResult>(IntakeResultDto.schema);
const githubAppSchema = typed<GitHubAppStatus>(GitHubAppStatusDto.schema);
const githubManifestSchema = typed<GitHubManifestStart>(GitHubManifestStartDto.schema);
const githubDeviceFlowSchema = typed<GitHubDeviceFlowStart>(GitHubDeviceFlowStartDto.schema);
const githubInstallationsSchema = typed<{ items: GitHubInstallation[] }>(GitHubInstallationsEnvelopeDto.schema);
const githubRepositoriesSchema = typed<GitHubRepositoriesEnvelope>(GitHubRepositoriesEnvelopeDto.schema);
const githubRulesetPlanSchema = typed<GitHubRulesetPlanResult>(GitHubRulesetPlanDto.schema);
const githubTokenValidationSchema = typed<GitHubTokenValidation>(GitHubTokenValidationDto.schema);

// The DTO class doubles as its own instance type, so these need no shared plain type.
const createdSchema = typed<ScheduleCreatedDto>(ScheduleCreatedDto.schema);
const previewSchema = typed<SchedulePreviewDto>(SchedulePreviewDto.schema);
const logSchema = typed<ScheduleLogDto>(ScheduleLogDto.schema);
const okSchema = typed<OkDto>(OkDto.schema);
const loginStatusSchema = typed<HarnessLoginStatus>(LoginStatusDto.schema);
const learningArchiveSchema = typed<LearningArchiveEntryDto[]>(
  z.array(
    z.looseObject({
      branch: z.string(),
      slug: z.string(),
      reason: z.string(),
      baselineScore: z.number().nullable(),
      candidateScore: z.number().nullable(),
      createdAt: z.string(),
      pullRequestUrl: z.string().nullable(),
    }),
  ),
);

const lessonsSchema = typed<Lesson[]>(
  z.array(
    z.looseObject({
      id: z.string(),
      repo: z.string(),
      text: z.string(),
      status: z.enum(["applied", "reverted"]),
      evidence: z.array(z.looseObject({ type: z.string(), id: z.string(), detail: z.string() })),
      created_at: z.string(),
      applied_at: z.string().nullable(),
      reverted_at: z.string().nullable(),
    }),
  ),
);
export interface RunVerifyEnvelope {
  ok: boolean;
  failures: Array<{ nodes: string[]; msg: string; hint: string }>;
}
const verifySchema = typed<RunVerifyEnvelope>(RunVerifyEnvelopeDto.schema);

const DOCUMENT_SCHEMAS: Readonly<Record<DocumentKind, z.ZodType<LoadedEnvelope>>> = {
  profiles: profilesEnvelopeSchema,
  memory: memoryEnvelopeSchema,
  suggestions: suggestionsEnvelopeSchema,
};

const UNAUTHORIZED = 401;

/**
 * Typed fetch wrapper. The token is read on every call, so a gate-supplied token is picked up by
 * the very next request. Every response body is parsed with the zod schema of the shared DTO that
 * the server answers with; a body that does not match resolves to `invalid`, never to bad data.
 * Maps every outcome onto ApiResult, so callers never need try/catch.
 */
/** A GET that takes longer than this fails as a network error. */
export const GET_TIMEOUT_MS = 30_000;

/** The orch the Sandbox pages read: the selected host, or its parent for a sandbox host. */
const sandboxBase = (): string => sandboxApiBase(selectedHostSnapshot().id);

export class ApiClient {
  constructor(private readonly status: StatusStore = connection) {}

  getActive(etag: string | null): Promise<ApiResult<ActiveEnvelope>> {
    return this.request("GET", `${apiBase()}/active`, activeSchema, { etag, quiet: true });
  }

  /** `base` is a host's API base (hostApiBase); omitted, the selected host. */
  getBuild(base: string = apiBase()): Promise<ApiResult<BuildInfo>> {
    return this.request("GET", `${base}/build`, buildSchema, { quiet: true });
  }

  /** Fetches origin on the host, then answers its refreshed build state. */
  checkBuild(base: string = apiBase()): Promise<ApiResult<BuildInfo>> {
    return this.request("POST", `${base}/build/check`, buildSchema);
  }

  getDeployHistory(base: string = apiBase()): Promise<ApiResult<DeployHistory>> {
    return this.request("GET", `${base}/build/history`, deployHistorySchema, { quiet: true });
  }

  getCapabilities(): Promise<ApiResult<CapabilitiesDto>> {
    return this.request("GET", `${sandboxBase()}/capabilities`, capabilitiesSchema, { quiet: true, timeoutMs: 6_000 });
  }

  getHubRankings(refresh = false): Promise<ApiResult<HubRankingsDto>> {
    return this.request("GET", `${apiBase()}/hub-rankings${refresh ? "?refresh=1" : ""}`, hubRankingsSchema, { quiet: true, timeoutMs: 8_000 });
  }

  getOrchStats(since: string | null): Promise<ApiResult<OrchStats>> {
    return this.request("GET", `${apiBase()}/stats${since === null ? "" : `?since=${encodeURIComponent(since)}`}`, orchStatsSchema, { quiet: true });
  }

  /** The server that serves this dashboard, whichever host is selected. */
  getLocalServerInfo(): Promise<ApiResult<ServerInfoDto>> {
    return this.request("GET", "/api/server-info", serverInfoSchema, { quiet: true });
  }

  getServerInfo(): Promise<ApiResult<ServerInfoDto>> {
    return this.request("GET", `${apiBase()}/server-info`, serverInfoSchema, { quiet: true });
  }

  /** `sandbox` reads the orch that owns the sandbox (sandboxApiBase) instead of the selected host's own orch. */
  getDashboardHealth(sandbox = false): Promise<ApiResult<DashboardHealthSummary>> {
    return this.request("GET", `${sandbox ? sandboxBase() : apiBase()}/health/dashboard`, dashboardHealthSchema, { quiet: true });
  }

  getStatusSources(): Promise<ApiResult<StatusSourcesEnvelope>> {
    return this.request("GET", `${sandboxBase()}/health/sources`, statusSourcesSchema, { quiet: true });
  }

  createIntake(input: IntakeInput): Promise<ApiResult<IntakeResult>> {
    return this.request("POST", `${apiBase()}/intake`, intakeResultSchema, { body: input });
  }

  validateGitHubToken(token: string, repositories: string[]): Promise<ApiResult<GitHubTokenValidation>> {
    return this.request("POST", `${sandboxBase()}/github/token/validate`, githubTokenValidationSchema, {
      body: { token, repositories },
    });
  }

  getGitHubApp(): Promise<ApiResult<GitHubAppStatus>> {
    return this.request("GET", `${sandboxBase()}/github/app`, githubAppSchema, { quiet: true });
  }

  startGitHubManifest(owner: string): Promise<ApiResult<GitHubManifestStart>> {
    return this.request("POST", `${sandboxBase()}/github/app/manifest`, githubManifestSchema, { body: { owner } });
  }

  completeGitHubManifest(code: string): Promise<ApiResult<GitHubAppStatus>> {
    return this.request("POST", `${sandboxBase()}/github/app/callback`, githubAppSchema, { body: { code } });
  }

  startGitHubUserAuthorization(): Promise<ApiResult<GitHubDeviceFlowStart>> {
    return this.request("POST", `${sandboxBase()}/github/app/device`, githubDeviceFlowSchema);
  }

  completeGitHubUserAuthorization(authorizationId: string): Promise<ApiResult<GitHubAppStatus>> {
    return this.request("POST", `${sandboxBase()}/github/app/device/complete`, githubAppSchema, {
      body: { authorization_id: authorizationId },
    });
  }

  getGitHubInstallations(): Promise<ApiResult<{ items: GitHubInstallation[] }>> {
    return this.request("GET", `${sandboxBase()}/github/installations`, githubInstallationsSchema, { quiet: true });
  }

  getGitHubRepositories(installationId: number): Promise<ApiResult<GitHubRepositoriesEnvelope>> {
    return this.request(
      "GET",
      `${sandboxBase()}/github/installations/${installationId}/repositories`,
      githubRepositoriesSchema,
      { quiet: true },
    );
  }

  changeGitHubRepository(installationId: number, repositoryId: number, selected: boolean): Promise<ApiResult<OkDto>> {
    return this.request(
      selected ? "PUT" : "DELETE",
      `${sandboxBase()}/github/installations/${installationId}/repositories/${repositoryId}`,
      okSchema,
    );
  }

  getGitHubRulesetPlan(input: {
    owner: string;
    repo: string;
    default_branch: string;
  }): Promise<ApiResult<GitHubRulesetPlanResult>> {
    return this.request("POST", `${sandboxBase()}/github/rulesets/plan`, githubRulesetPlanSchema, { body: input });
  }

  requestRestart(): Promise<ApiResult<RestartAcceptedDto>> {
    return this.request("POST", `${apiBase()}/build/restart`, restartSchema);
  }

  requestDeploy(base: string = apiBase(), skipChecks = false): Promise<ApiResult<RestartAcceptedDto>> {
    return this.request("POST", `${base}/build/deploy${skipChecks ? "?skip_checks=1" : ""}`, restartSchema);
  }

  getRuns(etag: string | null, bypassCache = false) {
    const suffix = bypassCache ? "?cache=skip" : "";
    return this.request("GET", `${apiBase()}/runs${suffix}`, runsSchema, { etag });
  }

  getRun(id: string, etag: string | null, bypassCache = false) {
    const suffix = bypassCache ? "?cache=skip" : "";
    return this.request("GET", `${apiBase()}/runs/${encodeURIComponent(id)}${suffix}`, runSchema, { etag });
  }

  stopRun(id: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/runs/${encodeURIComponent(id)}/stop`, okSchema);
  }

  resumeRun(id: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/runs/${encodeURIComponent(id)}/resume`, okSchema);
  }

  pauseRun(id: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/runs/${encodeURIComponent(id)}/pause`, okSchema);
  }

  /** `run set <id> max_parallel`: the run's own cap, 1-30 or -1 (unlimited, still bounded by the global cap). */
  setRunMaxParallel(id: string, value: number): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/runs/${encodeURIComponent(id)}/max-parallel`, okSchema, {
      body: { value },
    });
  }

  /** `limits resume <id>`: raise the reached limit to value, or ignore the reached limits, then resume. */
  resumeRunLimit(id: string, mode: "raise" | "ignore", value?: number): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/runs/${encodeURIComponent(id)}/limits/resume`, okSchema, {
      body: { mode, ...(value === undefined ? {} : { value }) },
    });
  }

  /** `run verify`: the failures that keep the run from finishing. */
  verifyRun(id: string): Promise<ApiResult<RunVerifyEnvelope>> {
    return this.request("GET", `${apiBase()}/runs/${encodeURIComponent(id)}/verify`, verifySchema);
  }

  /** Finish by hand. A reason is required by the server when verify fails. */
  finishRun(id: string, reason: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/runs/${encodeURIComponent(id)}/finish`, okSchema, { body: { reason } });
  }

  /** `node update ... done --force --reason`. */
  markNodeDone(runId: string, nodeId: string, reason: string): Promise<ApiResult<OkDto>> {
    return this.request(
      "POST",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/done`,
      okSchema,
      { body: { reason } },
    );
  }

  /** `node result --verdict full --summary`: a done node flagged for review, checked by a person. */
  markNodeReviewed(runId: string, nodeId: string, reason: string): Promise<ApiResult<OkDto>> {
    return this.request(
      "POST",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/reviewed`,
      okSchema,
      { body: { reason } },
    );
  }

  cancelNode(runId: string, nodeId: string): Promise<ApiResult<OkDto>> {
    return this.request(
      "POST",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/cancel`,
      okSchema,
    );
  }

  /** `node reap`: kill a finished-but-alive node's job tree, keep its result, set it done. */
  reapNode(runId: string, nodeId: string): Promise<ApiResult<OkDto>> {
    return this.request(
      "POST",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/reap`,
      okSchema,
    );
  }

  retryRun(id: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/runs/${encodeURIComponent(id)}/retry`, okSchema);
  }

  retryNode(runId: string, nodeId: string): Promise<ApiResult<OkDto>> {
    return this.request(
      "POST",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/retry`,
      okSchema,
    );
  }

  /** `node tell` from the user: herdr pane push, else the node's inbox. */
  tellNode(runId: string, nodeId: string, text: string): Promise<ApiResult<OkDto>> {
    return this.request(
      "POST",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/tell`,
      okSchema,
      { body: { text } },
    );
  }

  /** `node answer` from the user; without `ask`, the node's oldest open ask. */
  answerNode(runId: string, nodeId: string, text: string, ask?: string): Promise<ApiResult<OkDto>> {
    const body = ask === undefined ? { text } : { text, ask };
    return this.request(
      "POST",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/answer`,
      okSchema,
      { body },
    );
  }

  /** `run repoint`: the user picks one candidate pane as the coordinator. */
  repointRun(runId: string, socketPath: string, paneId: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/runs/${encodeURIComponent(runId)}/repoint`, okSchema, {
      body: { socket_path: socketPath, pane_id: paneId },
    });
  }

  getRunMessages(runId: string) {
    return this.request("GET", `${apiBase()}/runs/${encodeURIComponent(runId)}/messages`, runMessagesSchema, {
      quiet: true,
    });
  }

  stopActive(id: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/active/${encodeURIComponent(id)}/stop`, okSchema);
  }

  getJobLog(jobId: string) {
    return this.request("GET", `${apiBase()}/jobs/${encodeURIComponent(jobId)}/log`, jobLogSchema, { quiet: true });
  }

  /** A 404 is the normal answer for every harness but claude, so it must not move the freshness dot. */
  getJobChat(jobId: string) {
    return this.request("GET", `${apiBase()}/jobs/${encodeURIComponent(jobId)}/chat`, jobChatSchema, { quiet: true });
  }

  getRunNode(runId: string, nodeId: string) {
    return this.request(
      "GET",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}`,
      runNodeSchema,
      { quiet: true },
    );
  }

  /** The owner session's live window, or with `before` one page of older history. */
  getNodeActivity(runId: string, nodeId: string, before?: string) {
    const query = before === undefined ? "" : `?before=${encodeURIComponent(before)}`;
    return this.request(
      "GET",
      `${apiBase()}/runs/${encodeURIComponent(runId)}/nodes/${encodeURIComponent(nodeId)}/activity${query}`,
      nodeActivitySchema,
      { quiet: true },
    );
  }

  getDocument(kind: DocumentKind, etag: string | null): Promise<ApiResult<LoadedEnvelope>> {
    return this.request("GET", `${apiBase()}/${kind}`, DOCUMENT_SCHEMAS[kind], { etag });
  }

  /** Limits a profile or harness to chat, orch runs or both; the server runs `dispatch.ts <kind> set-usage`. */
  setUsage(kind: "profile" | "harness", id: string, usage: UsageChoice): Promise<ApiResult<UsageResultDto>> {
    return this.request(
      "PATCH",
      `${apiBase()}/${kind === "profile" ? "profiles" : "harnesses"}/${encodeURIComponent(id)}/usage`,
      usageSchema,
      { body: { usage } },
    );
  }

  putDocument(kind: DocumentKind, body: unknown, ifMatch: string): Promise<ApiResult<z.infer<typeof putOkSchema>>> {
    return this.request("PUT", `${apiBase()}/${kind}`, putOkSchema, { ifMatch, body });
  }

  getSchedules(etag: string | null): Promise<ApiResult<SchedulesEnvelope>> {
    return this.request("GET", `${apiBase()}/schedules`, schedulesSchema, { etag });
  }

  createSchedule(input: ScheduleInput): Promise<ApiResult<ScheduleCreatedDto>> {
    return this.request("POST", `${apiBase()}/schedules`, createdSchema, { body: input });
  }

  editSchedule(id: string, edit: ScheduleEdit): Promise<ApiResult<OkDto>> {
    return this.request("PUT", `${apiBase()}/schedules/${encodeURIComponent(id)}`, okSchema, { body: edit });
  }

  previewSchedule(cron: string): Promise<ApiResult<SchedulePreviewDto>> {
    return this.request("GET", `${apiBase()}/schedules/preview?cron=${encodeURIComponent(cron)}`, previewSchema, {
      quiet: true,
    });
  }

  scheduleAction(
    id: string,
    action: "run" | "enable" | "disable" | "mute" | "unmute" | "remove",
  ): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/schedules/${encodeURIComponent(id)}/${action}`, okSchema);
  }

  getScheduleRunLog(id: string, index: number): Promise<ApiResult<ScheduleLogDto>> {
    return this.request("GET", `${apiBase()}/schedules/${encodeURIComponent(id)}/runs/${index}/log`, logSchema, {
      quiet: true,
    });
  }

  /** `refresh` skips the server's short cache, for the Re-detect button. */
  getHarnesses(refresh = false): Promise<ApiResult<HarnessesEnvelope>> {
    return this.request("GET", `${apiBase()}/harnesses${refresh ? "?refresh=1" : ""}`, harnessesSchema, {
      quiet: true,
    });
  }

  saveJulesKey(key: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/harnesses/jules/key`, okSchema, { body: { key } });
  }

  startHarnessLogin(harness: string): Promise<ApiResult<HarnessLoginStatus>> {
    return this.request("POST", `${apiBase()}/harnesses/login`, loginStatusSchema, { body: { harness } });
  }

  /** Copilot only: the login Job for one action (sign in, read the account and plan, sign out). */
  startCopilotLogin(action: "login" | "status" | "logout"): Promise<ApiResult<HarnessLoginStatus>> {
    return this.request("POST", `${apiBase()}/harnesses/login`, loginStatusSchema, { body: { harness: "copilot", action } });
  }

  /** Kiro, Devin and Cursor: the same three login actions as Copilot, by harness id. */
  startHarnessAction(harness: string, action: "login" | "status" | "logout"): Promise<ApiResult<HarnessLoginStatus>> {
    return this.request("POST", `${apiBase()}/harnesses/login`, loginStatusSchema, { body: { harness, action } });
  }

  getHarnessLogin(id: string): Promise<ApiResult<HarnessLoginStatus>> {
    return this.request("GET", `${apiBase()}/harnesses/login/${encodeURIComponent(id)}`, loginStatusSchema, {
      quiet: true,
    });
  }

  stopHarnessLogin(id: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/harnesses/login/${encodeURIComponent(id)}/stop`, okSchema);
  }

  profileSanity(profiles?: readonly string[]) {
    const body =
      profiles === undefined || profiles.length === 0
        ? undefined
        : profiles.length === 1
          ? { profile: profiles[0] }
          : { profiles };
    return this.request("POST", `${apiBase()}/profiles/sanity`, sanitySchema, { body });
  }

  scanSuggestions(): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/suggestions/scan`, okSchema);
  }

  applySuggestions(ids?: readonly string[], all?: boolean) {
    const body = all === true ? { all: true } : ids !== undefined && ids.length > 0 ? { ids } : undefined;
    return this.request("POST", `${apiBase()}/suggestions/apply`, suggestionApplySchema, { body });
  }

  dismissSuggestion(id: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/suggestions/${encodeURIComponent(id)}/dismiss`, okSchema);
  }

  getLessons(): Promise<ApiResult<Lesson[]>> {
    return this.request("GET", `${apiBase()}/learning/lessons`, lessonsSchema);
  }

  getLearningArchive(): Promise<ApiResult<LearningArchiveEntryDto[]>> {
    return this.request("GET", `${apiBase()}/learning/archive`, learningArchiveSchema);
  }

  changeLesson(id: string, action: "apply" | "revert"): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/learning/lessons/${encodeURIComponent(id)}/${action}`, okSchema);
  }

  revertLearningOutcome(id: string): Promise<ApiResult<OkDto>> {
    return this.request("POST", `${apiBase()}/learning/outcomes/${encodeURIComponent(id)}/revert`, okSchema);
  }

  private headersFor(method: Method, options: RequestOptions): Headers {
    const headers = new Headers();
    const token = getToken();
    if (token !== null) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    if (options.etag) {
      headers.set("If-None-Match", options.etag);
    }
    if (options.ifMatch !== undefined) {
      headers.set("If-Match", options.ifMatch);
    }
    if (method === "PUT") {
      headers.set("Content-Type", "application/json");
    }
    return headers;
  }

  async request<T>(
    method: Method,
    path: string,
    schema: z.ZodType<T>,
    options: RequestOptions = {},
  ): Promise<ApiResult<T>> {
    const headers = this.headersFor(method, options);
    const init: RequestInit = { method, headers, cache: "no-store" };
    if (method === "PUT" || method === "PATCH" || (method === "POST" && options.body !== undefined)) {
      headers.set("Content-Type", "application/json");
      init.body = JSON.stringify(options.body);
    }
    const isGet = method === "GET";
    if (isGet) {
      // A request that never answers must end as an error the page can show, not a loader that never stops.
      init.signal = AbortSignal.timeout(options.timeoutMs ?? GET_TIMEOUT_MS);
    }
    const watch = isGet && options.quiet !== true;
    let res: Response;
    try {
      res = await fetch(path, init);
    } catch (err) {
      if (err instanceof Error) {
        if (watch) {
          this.status.network();
        }
        return { kind: "network" };
      }
      throw err;
    }
    if (res.status === 304) {
      if (isGet) {
        this.status.ok();
      }
      return { kind: "unchanged" };
    }
    const parsed = await ApiClient.parseJson(res);
    if (res.status === UNAUTHORIZED) {
      this.status.requireAuth();
    }
    if (!res.ok || parsed === undefined) {
      // The dispatcher answers { error: { code, message } }; the dashboard shape is { error: string }.
      const nested = typeof parsed === "object" && parsed !== null ? (parsed as { error?: unknown }).error : undefined;
      const flat = typeof nested === "object" && nested !== null && typeof (nested as { message?: unknown }).message === "string" ? { error: (nested as { message: string }).message } : parsed;
      const failure = errorSchema.safeParse(flat);
      const body: ApiError | null = failure.success && typeof flat === "object" ? (flat as ApiError) : null;
      if (watch && res.status !== UNAUTHORIZED) {
        this.status.fail(body?.error ?? `HTTP ${res.status}`);
      }
      return { kind: "error", status: res.status, body };
    }
    const checked = schema.safeParse(parsed);
    if (!checked.success) {
      const message = `unexpected response from ${path}: ${checked.error.issues[0]?.message ?? "bad shape"}`;
      if (watch) {
        this.status.fail(message);
      }
      return { kind: "invalid", message };
    }
    if (isGet) {
      this.status.ok();
    }
    return { kind: "ok", body: checked.data, etag: res.headers.get("ETag") };
  }

  private static async parseJson(res: Response): Promise<unknown> {
    try {
      return await res.json();
    } catch (err) {
      if (err instanceof Error) {
        return undefined;
      }
      throw err;
    }
  }
}

export const api = new ApiClient();
