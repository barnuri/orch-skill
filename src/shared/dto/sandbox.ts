import { z } from "zod";

const repoName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/, "repo must be owner/name").max(200);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);

/** Same pattern as the dispatcher ui-api (agent-sandbox src/ui-api/schemas.ts CHAT_ID_PATTERN). */
export const CHAT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{7,39}$/;
export const TASK_STATES = ["queued", "waiting-quota", "running", "pr-open", "waiting-review", "done", "failed", "cancelled", "rejected", "dismissed"] as const;
export const TASK_TITLE_MAX = 200;
export const TASK_BODY_MAX = 20_000;

export const SandboxTaskStateSchema = z.enum(TASK_STATES);

/** Only requests use the strict enum. A newer dispatcher may return additional states. */
export function isSandboxTaskState(state: string): state is SandboxTaskState {
  return (TASK_STATES as readonly string[]).includes(state);
}

/** Older dispatchers report a dismissed task as failed with dismissal metadata. */
export function sandboxTaskState(task: { state: string; dismissed?: unknown }): string {
  return task.state === "failed" && task.dismissed != null ? "dismissed" : task.state;
}

export function isClosedTaskState(state: string): boolean {
  return state === "dismissed" || state === "rejected";
}

export const SandboxTaskIdParamsSchema = z.object({ id });

export const SandboxTaskInputSchema = z
  .object({
    repo: repoName,
    title: z.string().trim().min(1).max(TASK_TITLE_MAX),
    body: z.string().max(TASK_BODY_MAX),
    privacy: z.enum(["no-train", "any"]).optional(),
    matrix: z.enum(["free", "free,harnesses"]).optional(),
    /** Alias of matrix "all available": one child per available source, the rest wait. */
    ultracode: z.boolean().optional(),
    /** `false`: issue-less task, kept in the sandbox store only, no GitHub issue in the target repo. */
    issue: z.boolean().optional(),
  })
  .strict();

export const SandboxTaskQuerySchema = z.object({ state: SandboxTaskStateSchema.optional(), repo: repoName.optional() });

export const SandboxMessageInputSchema = z.object({ text: z.string().trim().min(1).max(TASK_BODY_MAX) }).strict();

export const SandboxChatInputSchema = z
  .object({
    chat_id: z.string().regex(CHAT_ID_PATTERN).optional(),
    repo: repoName,
    messages: z
      .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(TASK_BODY_MAX) }).strict())
      .min(1)
      .max(100),
  })
  .strict();

export const SandboxChatTaskInputSchema = z.object({ title: z.string().trim().min(1).max(TASK_TITLE_MAX).optional() }).strict();

/** One earlier attempt of a task. The dispatcher sends `attempt_history` on task detail only; an older one omits it. */
export const SandboxAttemptSchema = z.object({
  task_id: z.string(),
  attempt: z.number(),
  source: z.string(),
  state: z.string(),
  started: z.string().nullable(),
  updated: z.string(),
  reason: z.string().nullable(),
});
export type SandboxAttempt = z.infer<typeof SandboxAttemptSchema>;

export const SandboxTaskSchema = z.looseObject({
  attempt_history: z.array(SandboxAttemptSchema).optional(),
  id: z.string(),
  repo: z.string(),
  issue: z.union([z.number(), z.string()]).nullable().optional(),
  issue_url: z.string().nullable().optional(),
  state: z.string(),
  pr_url: z.string().nullable().optional(),
  auto_merge_pr: z.boolean().optional(),
  attempts: z.number().int().nonnegative(),
  started: z.string().nullable().optional(),
  updated: z.string().nullable().optional(),
  /** Last worker output of a running task. `stale`: none for the idle limit (default 10 min). */
  last_activity: z.string().nullable().optional(),
  stale: z.boolean().optional(),
  model: z.string().nullable().optional(),
  policy: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
  /** True when the repo matches a test-repo pattern. Absent on an older dispatcher. */
  test_repo: z.boolean().optional(),
  /** The same flag under the name every page filters on. Absent on an older dispatcher. */
  isTest: z.boolean().optional(),
  /** Optional dismissal metadata, including on older dispatchers. */
  dismissed: z.object({ by: z.string(), at: z.string() }).nullable().optional(),
  sources: z.array(z.looseObject({ kind: z.string(), source: z.string().nullable().optional(), model: z.string().nullable().optional(), reason: z.string().nullable().optional(), until: z.number().nullable().optional(), at: z.string().optional() })).optional(),
}).transform((task) => ({ ...task, state: sandboxTaskState(task) }));

/** `GET /tasks` on the dispatcher: `{ tasks }`. Contract fixtures: src/server/sandbox/contract/. */
export const SandboxTaskListSchema = z.object({ tasks: z.array(SandboxTaskSchema) });

/** `GET /repos` on the dispatcher: the allow-list with the privacy default of each repo. */
export const SandboxRepoSchema = z.looseObject({ full_name: repoName, privacy: z.enum(["no-train", "any"]), isTest: z.boolean().optional() });
export const SandboxRepoListSchema = z.object({ repos: z.array(SandboxRepoSchema) });
/** `GET /repos/accessible` on the dispatcher: every repository the dispatcher's token reaches, one page, with its policy and whether tasks and chats may use it. */
export const SandboxRepoAccessSchema = z.looseObject({
  full_name: repoName,
  visibility: z.enum(["public", "private", "internal", "unknown"]),
  private: z.boolean(),
  privacy: z.enum(["no-train", "any"]),
  policy_source: z.enum(["override", "visibility"]),
  allowed: z.boolean(),
  source: z.enum(["configured", "added", "token"]).nullable(),
  accessible: z.boolean(),
  push: z.boolean().optional(),
  reason: z.string().optional(),
  /** Set when a policy override is ignored (private repo) or loosens a repo to may-train; null or absent otherwise. */
  policy_warning: z.string().nullable().optional(),
});
export const SandboxRepoAccessPageSchema = z.object({
  repos: z.array(SandboxRepoAccessSchema),
  page: z.number().int().positive(),
  per_page: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  has_more: z.boolean(),
});
export const SandboxRepoAccessQuerySchema = z.object({
  q: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).max(1000).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  allowed: z.enum(["1", "0"]).optional(),
});
export const SandboxRepoAllowInputSchema = z.object({ repo: repoName });
/** `GET/PUT /repos/scope` and the deny, undeny and refresh routes on the dispatcher. */
export const SandboxScopeModeSchema = z.enum(["token", "allowlist"]);
export const SandboxRepoScopeSchema = z.looseObject({
  mode: SandboxScopeModeSchema,
  effective: z.number().int().nonnegative(),
  reachable: z.number().int().nonnegative(),
  writable: z.number().int().nonnegative(),
  deny: z.array(z.string()),
  allow: z.array(z.string()),
  last_refresh: z.string().nullable(),
  refresh_error: z.string().nullable(),
  exclude_archived: z.boolean(),
  exclude_forks: z.boolean(),
  exclude_disabled: z.boolean(),
  tasks_per_repo_per_hour: z.number().int().nonnegative(),
  warning: z.string().nullable(),
  rate: z.looseObject({ blocked_until: z.string().nullable() }),
  search: z.looseObject({ calls: z.number(), not_modified: z.number(), rate_limited: z.number(), last_search: z.string().nullable() }),
});
export const SandboxRepoScopeUpdateSchema = z.object({
  mode: SandboxScopeModeSchema.optional(),
  allow: z.array(z.string().min(1).max(200)).max(200).optional(),
  exclude_archived: z.boolean().optional(),
  exclude_forks: z.boolean().optional(),
  exclude_disabled: z.boolean().optional(),
});
export const SandboxRepoPatternInputSchema = z.object({ repo: z.string().min(1).max(200) });
export const SandboxRepoAuditSchema = z.object({
  repos: z.array(z.looseObject({ repo: z.string(), tasks: z.number(), last_task: z.string().nullable(), last_state: z.string(), pull_requests: z.array(z.string()) })),
});
export type SandboxRepoScope = z.infer<typeof SandboxRepoScopeSchema>;
export type SandboxRepoScopeUpdate = z.infer<typeof SandboxRepoScopeUpdateSchema>;
export type SandboxRepoAudit = z.infer<typeof SandboxRepoAuditSchema>;
export type SandboxRepoAccess = z.infer<typeof SandboxRepoAccessSchema>;
export type SandboxRepoAccessPage = z.infer<typeof SandboxRepoAccessPageSchema>;
/** `GET/PUT /test-repos` on the dispatcher: repos whose PRs and failed tasks never count toward Needs you. */
export const SandboxTestReposSchema = z.object({
  patterns: z.array(z.string()),
  configured: z.boolean(),
  suggested: z.array(z.string()),
  matching: z.array(z.string()),
});
export const SandboxTestReposInputSchema = z.object({ patterns: z.array(z.string().regex(/^[A-Za-z0-9._*-]+\/[A-Za-z0-9._*-]+$/, "pattern must be owner/name, * allowed")).max(100) }).strict();
export const SandboxDismissInputSchema = z.object({ by: z.string().trim().min(1).max(80).optional() }).strict();
export const SandboxDismissFailedInputSchema = z.object({ older_than_days: z.number().int().min(0).max(3650), by: z.string().trim().min(1).max(80).optional() }).strict();
export const SandboxDismissFailedResultSchema = z.object({ dismissed: z.number().int().nonnegative(), task_ids: z.array(z.string()) });
export type SandboxTestRepos = z.infer<typeof SandboxTestReposSchema>;
export type SandboxDismissFailedResult = z.infer<typeof SandboxDismissFailedResultSchema>;

export const SandboxTaskCreatedSchema = z.looseObject({ id: z.string(), issue_url: z.string().nullable().optional() });
export const SandboxAcceptedSchema = z.looseObject({});

const count = z.number().int().nonnegative();

/** Worker capacity the dispatcher reads from the node (`workers.limit: auto`). */
export const SandboxWorkerCapacitySchema = z.looseObject({
  mode: z.enum(["auto", "manual"]),
  limit: z.number().int().positive(),
  reason: z.string(),
  node: z.looseObject({ cpu_cores: z.number(), memory_gib: z.number() }).nullable(),
  per_worker: z.looseObject({ cpu_cores: z.number(), memory_gib: z.number() }),
  reserved: z.looseObject({ cpu_cores: z.number(), memory_gib: z.number() }),
  running: z.number().int().nonnegative(),
  used: z.looseObject({ cpu_cores: z.number(), memory_gib: z.number() }),
});
export type SandboxWorkerCapacity = z.infer<typeof SandboxWorkerCapacitySchema>;

/** `GET /overview` on the dispatcher: everything the Sandbox Overview page shows, aggregated in one call. */
export const SandboxOverviewSchema = z.object({
  generated_at: z.string(),
  worker_limit: z.number().int().positive(),
  capacity: SandboxWorkerCapacitySchema.nullish(),
  needs_you: z.object({
    pull_requests: z.array(z.object({ task_id: z.string(), repo: z.string(), title: z.string(), pr_url: z.string(), updated: z.string() })),
    failed: z.array(z.object({ task_id: z.string(), repo: z.string(), title: z.string(), reason: z.string().nullable(), attempts: count, updated: z.string() })),
    chats: z.array(z.object({ chat_id: z.string(), repo: z.string(), since: z.string() })),
  }),
  running: z.array(
    z.object({
      task_id: z.string(),
      title: z.string(),
      state: z.enum(["queued", "waiting-quota", "running"]),
      started: z.string().nullable(),
      model: z.string().nullable(),
      policy: z.string(),
      repos: z.array(z.object({ repo: z.string(), state: z.string(), pr_url: z.string().nullable() })),
    }),
  ),
  week: z.object({
    days: z.array(z.object({ date: z.string(), tasks: count, succeeded: count, failed: count, tokens_in: count, tokens_out: count })),
    tasks: count,
    success_rate: z.number().min(0).max(1).nullable(),
    median_minutes_to_pr: z.number().nonnegative().nullable(),
    repos: z.array(z.object({ repo: z.string(), tasks: count })),
  }),
  /** Items of test repos that Needs you leaves out. Absent on an older dispatcher. */
  hidden: z.object({ test_repo_pull_requests: count, test_repo_failed: count, test_repo_tasks: count.optional() }).optional(),
  pull_requests: z.object({ opened: count, merged_by_sandbox: count }),
});
const waitingAction = z.object({ kind: z.enum(["open", "retry", "answer", "approve", "setup", "guardrails", "info"]), label: z.string(), endpoint: z.string().nullable() });
/** `GET /waiting` on the dispatcher: everything that waits for the owner, newest first. Rows and counts come from one server pass. */
export const SandboxWaitingSchema = z.object({
  generated_at: z.string(),
  count: count,
  counts: z.object({ pull_request: count, failed: count, input: count, credential: count, policy: count, quota: count }),
  rows: z.array(z.object({
    id: z.string(),
    kind: z.enum(["pull_request", "failed", "input", "credential", "policy", "quota"]),
    title: z.string(),
    repo: z.string().nullable(),
    detail: z.string().nullable(),
    updated: z.string(),
    task_id: z.string().nullable(),
    link: z.object({ kind: z.enum(["task", "pr", "chat", "setup", "guardrails"]), ref: z.string(), url: z.string().nullable() }),
    action: waitingAction,
    secondary: waitingAction.nullable(),
    checks: z.enum(["passing", "failing", "pending", "unknown"]).nullable(),
    auto_merge: z.object({ allowed: z.boolean(), reason: z.string() }).nullable(),
    auto_merge_pr: z.boolean().optional(),
    eta: z.string().nullable(),
    not_wanted: z.boolean().optional(),
    informational: z.boolean(),
  })),
  hidden: z.object({ test_repo_items: count, not_wanted: count.optional() }),
});
export const SandboxMergePreviewSchema = z.object({
  task_id: z.string(), repo: z.string(),
  pr: z.object({ number: z.number(), title: z.string(), url: z.string(), open: z.boolean() }),
  checks: z.object({ state: z.enum(["green", "pending", "red", "none"]), items: z.array(z.object({ name: z.string(), state: z.enum(["green", "pending", "red"]) })) }),
  changed_lines: z.number(), files: z.number(), mergeable: z.boolean(), mergeable_state: z.string(),
  method: z.enum(["squash", "merge", "rebase"]), can_merge: z.boolean(), blocked_reason: z.string().nullable(), auto_merge_pr: z.boolean(),
});
export type SandboxMergePreview = z.infer<typeof SandboxMergePreviewSchema>;
export const SandboxMergeResultSchema = z.object({ merged: z.boolean(), sha: z.string().nullish(), method: z.string().nullish(), pr: z.unknown().optional() });
export const SandboxAutoMergeFlagSchema = z.object({ task_id: z.string(), auto_merge_pr: z.boolean() });
export type SandboxWaiting = z.infer<typeof SandboxWaitingSchema>;
export type SandboxWaitingRow = SandboxWaiting["rows"][number];
export const SandboxOverviewQuerySchema = z.object({ offset: z.coerce.number().int().min(-840).max(840).optional(), test: z.enum(["0", "1"]).optional() });
export const SandboxWaitingQuerySchema = SandboxOverviewQuerySchema.extend({ not_wanted: z.enum(["0", "1"]).optional() });
export const SandboxNotWantedInputSchema = z.object({ id: z.string().min(1).max(200), not_wanted: z.boolean() });
export const SandboxNotWantedBulkInputSchema = z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(500), not_wanted: z.boolean() });
export type SandboxOverview = z.infer<typeof SandboxOverviewSchema>;

export type SandboxTaskState = z.infer<typeof SandboxTaskStateSchema>;
export type SandboxRepo = z.infer<typeof SandboxRepoSchema>;
export type SandboxTask = z.infer<typeof SandboxTaskSchema>;
export type SandboxTaskInput = z.infer<typeof SandboxTaskInputSchema>;
export type SandboxTaskCreated = z.infer<typeof SandboxTaskCreatedSchema>;
export type SandboxChatMessage = z.infer<typeof SandboxChatInputSchema>["messages"][number];

export function taskItems(list: z.infer<typeof SandboxTaskListSchema>): SandboxTask[] {
  return list.tasks;
}

export const TASK_GROUP_REPOS_MAX = 8;
export const SandboxGroupIdParamsSchema = z.object({ id });

/** `POST /tasks` with `repos`: one issue per repo. Exactly one of `repo` and `repos` per request. */
export const SandboxGroupTaskInputSchema = z
  .object({
    repos: z.array(repoName).min(1).max(TASK_GROUP_REPOS_MAX),
    title: z.string().trim().min(1).max(TASK_TITLE_MAX),
    body: z.string().max(TASK_BODY_MAX),
    privacy: z.enum(["no-train", "any"]).optional(),
  })
  .strict();

export const SandboxGroupChildCreatedSchema = z.looseObject({
  repo: z.string(),
  id: z.string().nullable(),
  issue_url: z.string().nullable(),
  error: z.string().nullable(),
});
export const SandboxGroupCreatedSchema = z.looseObject({ group_id: z.string(), children: z.array(SandboxGroupChildCreatedSchema) });

export const TASK_GROUP_STATES = ["queued", "running", "done", "partial", "failed", "cancelled"] as const;
export const SandboxGroupStateSchema = z.enum(TASK_GROUP_STATES);

export const SandboxGroupChildSchema = z.looseObject({
  repo: z.string(),
  id: z.string().nullable(),
  issue: z.union([z.number(), z.string()]).nullable().optional(),
  issue_url: z.string().nullable().optional(),
  state: z.string(),
  pr_url: z.string().nullable().optional(),
  attempts: z.number().int().nonnegative(),
  started: z.string().nullable().optional(),
  updated: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  policy: z.string().nullable().optional(),
  reason: z.string().nullable().optional(),
});

export const SandboxGroupSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  created: z.string().nullable().optional(),
  updated: z.string().nullable().optional(),
  state: SandboxGroupStateSchema,
  repos: z.array(z.string()),
  children: z.array(SandboxGroupChildSchema),
});
export const SandboxGroupListSchema = z.object({ groups: z.array(SandboxGroupSchema) });

/** Body of `POST /task-groups/:id/cancel|retry`: one repo, or all children when absent. */
export const SandboxGroupActionInputSchema = z.object({ repo: repoName.optional() }).strict();

export type SandboxGroupState = z.infer<typeof SandboxGroupStateSchema>;
export type SandboxGroupChild = z.infer<typeof SandboxGroupChildSchema>;
export type SandboxGroup = z.infer<typeof SandboxGroupSchema>;
export type SandboxGroupTaskInput = z.infer<typeof SandboxGroupTaskInputSchema>;
export type SandboxGroupCreated = z.infer<typeof SandboxGroupCreatedSchema>;

const budgetWindow = z.object({
  window: z.enum(["minute", "hour", "day", "month"]),
  metric: z.enum(["requests", "tokens"]),
  used: z.number(),
  limit: z.number().nullable(),
  resets_at: z.number().nullable(),
  /** Epoch ms the used count starts from (the last reset). Absent from dispatchers older than the ledger view. */
  since: z.number().optional(),
  exact: z.boolean(),
});

export const BudgetSourceSchema = z.looseObject({
  id: z.string(),
  kind: z.enum(["provider-key", "provider-model", "native-model", "harness-login", "worker-slot"]),
  label: z.string(),
  group: z.string(),
  policy: z.enum(["no-train", "may-train"]),
  state: z.enum(["ready", "cooling", "quarantined", "needs-key", "needs-login", "uncertified"]),
  until: z.number().nullable(),
  reason: z.string().nullable(),
  confidence: z.enum(["known", "estimated", "unknown"]),
  citation: z.string().nullable().optional(),
  windows: z.array(budgetWindow),
  totals: z.object({ requests: z.number(), tokens_in: z.number(), tokens_out: z.number(), passed: z.number(), failed: z.number() }).optional(),
  serving_now: z.boolean(),
});

export const BudgetChainEntrySchema = z.looseObject({
  position: z.number(),
  id: z.string(),
  label: z.string(),
  model: z.string(),
  usable: z.boolean(),
  reason: z.string(),
  eta: z.number().nullable(),
  serving_now: z.boolean(),
});

/** One zero-config native model (opencode or Kilo free model): state, usage, learned limit, terms and last probe. */
export const BudgetNativeRowSchema = z.looseObject({
  key: z.string(),
  source: z.enum(["opencode", "kilo"]),
  model: z.string(),
  label: z.string(),
  state: z.enum(["ready", "cooling", "probe-failed", "gone"]),
  reason: z.string().nullable(),
  used_today: z.number(),
  used_total: z.number(),
  learned_limit: z.number().nullable(),
  resets_at: z.number().nullable(),
  probe_at: z.number().nullable(),
  terms: z.enum(["may-train", "no-train"]),
  terms_basis: z.string(),
  terms_citation: z.string(),
  context_tokens: z.number().nullable(),
  max_output_tokens: z.number().nullable(),
  tool_calling: z.boolean().nullable(),
  probe_state: z.enum(["verified", "limited", "unusable", "unprobed"]).default("unprobed"),
  probe_reason: z.string().default(""),
  last_probe: z.object({ at: z.number(), outcome: z.string(), reason: z.string(), latency_ms: z.number() }).nullable(),
  discovered_at: z.number(),
});
export const BudgetNativesSchema = z.object({
  rows: z.array(BudgetNativeRowSchema),
  usable: z.number(),
  total: z.number(),
  last_discovery: z.number().nullable(),
  fallback: z.boolean(),
});

/** `GET /budget` on the dispatcher: every source with its limits, plus the selection chain. */
export const BudgetViewSchema = z.object({
  natives: BudgetNativesSchema.optional(),
  now: z.number(),
  sources: z.array(BudgetSourceSchema),
  chain: z.array(BudgetChainEntrySchema),
  waiting: z.array(z.object({ task_id: z.string(), reason: z.string(), eta: z.number().nullable() })),
});
export type BudgetView = z.infer<typeof BudgetViewSchema>;

const SPLIT_PARENT_STATES = ["planning", "awaiting-approval", "running", "integrating", "succeeded", "partial", "failed", "cancelled"] as const;
const SPLIT_CHILD_STATES = ["pending", "queued", "running", "succeeded", "failed", "cancelled", "skipped"] as const;

export const SplitSubtaskSchema = z.looseObject({
  id: z.string(),
  goal: z.string(),
  files: z.array(z.string()),
  dependsOn: z.array(z.string()),
  testCommand: z.string().optional(),
  size: z.enum(["s", "m", "l"]),
});

export const SplitPlanSchema = z.object({ summary: z.string(), subtasks: z.array(SplitSubtaskSchema) });

export const SplitChildSchema = z.looseObject({
  subtask: z.string(),
  task_id: z.string().nullable(),
  state: z.enum(SPLIT_CHILD_STATES),
  attempts: z.number(),
  source: z.string().nullable(),
  model: z.string().nullable(),
  tokens: z.number(),
  started: z.string().nullable(),
  finished: z.string().nullable(),
  duration_ms: z.number().nullable(),
});

/** `GET /split/{id}` on the dispatcher: the plan of a split task with its subtasks. */
export const SplitViewSchema = z.object({
  task_id: z.string(),
  state: z.enum(SPLIT_PARENT_STATES),
  plan: SplitPlanSchema.nullable(),
  added_dependencies: z.array(z.object({ subtask: z.string(), after: z.string() })),
  review_required: z.boolean(),
  token_budget: z.number(),
  tokens_used: z.number(),
  pull_request: z.number().nullable(),
  note: z.string().nullable(),
  children: z.array(SplitChildSchema),
  sources: z.array(z.string()),
});
export type SplitView = z.infer<typeof SplitViewSchema>;

/** `GET /split/settings`: how many workers run at once and when a task is split by itself. */
export const SplitSettingsSchema = z.object({
  worker_limit: z.number().int().min(1).max(12),
  worker_limit_mode: z.enum(["auto", "manual"]).optional(),
  effective_limit: z.number().int().positive().optional(),
  capacity: SandboxWorkerCapacitySchema.nullish(),
  threshold_tokens: z.number().int(),
  token_budget: z.number().int(),
  max_subtasks: z.number().int(),
});
export type SplitSettings = z.infer<typeof SplitSettingsSchema>;
export const SplitSettingsPatchSchema = SplitSettingsSchema.omit({ effective_limit: true, capacity: true }).partial();
export const SplitApproveInputSchema = z.object({ plan: SplitPlanSchema.optional() });

const mergeMethod = z.enum(["squash", "merge", "rebase"]);
const mergeLimits = z.object({ maxChangedLines: z.number(), maxFiles: z.number(), method: mergeMethod });
export const AutoMergeRuleSchema = z.object({
  pattern: z.string(),
  mode: z.enum(["inherit", "allow", "deny"]),
  maxChangedLines: z.number().optional(),
  maxFiles: z.number().optional(),
  method: mergeMethod.optional(),
});
export const AutoMergePolicySchema = z.object({
  repo: z.string(),
  allowed: z.boolean(),
  source: z.string(),
  rule: z.string(),
  reason: z.string(),
  limits: mergeLimits,
});
/** `GET /automerge` of the dispatcher: the global switch, the kill switch, the rules and the effective policy of every repo. */
export const AutoMergeViewSchema = z.object({
  global: z.enum(["allow", "deny"]),
  stopped: z.boolean(),
  rules: z.array(AutoMergeRuleSchema),
  limits: mergeLimits,
  max_per_hour_per_repo: z.number(),
  max_per_day_global: z.number(),
  repos: z.array(AutoMergePolicySchema),
});
export type AutoMergeView = z.infer<typeof AutoMergeViewSchema>;
export type AutoMergeRule = z.infer<typeof AutoMergeRuleSchema>;
export const AutoMergeSettingsInputSchema = z.object({
  global: z.enum(["allow", "deny"]).optional(),
  max_changed_lines: z.number().int().min(1).max(100_000).optional(),
  max_files: z.number().int().min(1).max(10_000).optional(),
  method: mergeMethod.optional(),
  max_per_hour_per_repo: z.number().int().min(1).max(1000).optional(),
  max_per_day_global: z.number().int().min(1).max(10_000).optional(),
});
export const AutoMergeRuleInputSchema = z.object({
  pattern: z.string().regex(/^[A-Za-z0-9._*-]+\/[A-Za-z0-9._*-]+$/, "pattern must be owner/name, * allowed"),
  mode: z.enum(["inherit", "allow", "deny"]),
  max_changed_lines: z.number().int().min(1).optional(),
  max_files: z.number().int().min(1).optional(),
  method: mergeMethod.optional(),
});
export const AutoMergePatternInputSchema = z.object({ pattern: AutoMergeRuleInputSchema.shape.pattern });
export const AutoMergeAuditSchema = z.object({
  audit: z.array(z.object({ at: z.string(), actor: z.string(), action: z.string(), old: z.unknown(), new: z.unknown() })),
});
export type AutoMergeAudit = z.infer<typeof AutoMergeAuditSchema>;
export const AutoMergeTokenSchema = z.object({
  login: z.string().nullable(),
  kind: z.enum(["classic", "fine-grained", "unknown"]),
  canMerge: z.boolean().nullable(),
  warning: z.string().nullable(),
});
export type AutoMergeToken = z.infer<typeof AutoMergeTokenSchema>;
export const AutoMergeRevertInputSchema = z.object({ task_id: z.string().min(1).max(200) });
export const AutoMergeRevertSchema = z.object({
  record: z.object({ revertPr: z.object({ number: z.number(), url: z.string() }).nullable() }).passthrough(),
});
export type AutoMergeRevert = z.infer<typeof AutoMergeRevertSchema>;

const StatsSpreadSchema = z.object({ median: z.number().nullable(), p90: z.number().nullable() });
export const SandboxStatsRowSchema = z.object({
  key: z.string(),
  tasks: z.number(),
  attempts: z.number(),
  succeeded: z.number(),
  prOpened: z.number(),
  merged: z.number(),
  successRate: z.number().nullable(),
  failures: z.object({ quota: z.number(), no_changes: z.number(), timeout: z.number(), harness_error: z.number(), rejected: z.number() }),
  attemptMs: StatsSpreadSchema,
  successMs: StatsSpreadSchema,
  timeToPrMs: StatsSpreadSchema,
  tokensIn: z.number(),
  tokensOut: z.number(),
  lastUsed: z.string().nullable(),
});
export type SandboxStatsRow = z.infer<typeof SandboxStatsRowSchema>;

/** `GET /stats?since=&kind=` on the dispatcher: per model, harness and source, plus the matrix winners. */
export const SandboxStatsSchema = z.object({
  since: z.string().nullable(),
  kind: z.enum(["all", "task", "matrix", "split"]),
  generatedAt: z.string(),
  totals: z.object({ tasks: z.number(), attempts: z.number(), succeeded: z.number() }),
  models: z.array(SandboxStatsRowSchema),
  harnesses: z.array(SandboxStatsRowSchema),
  sources: z.array(SandboxStatsRowSchema),
  matrix: z.array(z.object({
    parentId: z.string(),
    first: z.string().nullable(),
    best: z.string().nullable(),
    children: z.array(z.object({ source: z.string(), model: z.string().nullable(), state: z.string(), finished: z.string().nullable(), durationMs: z.number().nullable(), prNumber: z.number().nullable() })),
  })),
});
export type SandboxStats = z.infer<typeof SandboxStatsSchema>;
export const SandboxStatsQuerySchema = z.object({ since: z.string().optional(), kind: z.enum(["all", "task", "matrix", "split"]).optional() });

export const MatrixOptionSchema = z.object({
  source: z.string(),
  harness: z.string(),
  model: z.string(),
  kind: z.enum(["free", "harness", "paid"]),
  available: z.boolean(),
  reason: z.string().nullable(),
  quota: z.enum(["ready", "cooling", "unavailable"]),
  wake_at: z.string().nullable(),
});
export const MatrixOptionsSchema = z.object({ options: z.array(MatrixOptionSchema) });
export type MatrixOptions = z.infer<typeof MatrixOptionsSchema>;

export const SandboxRolloutInputSchema = z.object({ commit: z.string().regex(/^[0-9a-f]{7,40}$/) }).strict();
export const SandboxHostUpdateInputSchema = z.object({ commit: z.string().regex(/^[0-9a-f]{7,40}$/).optional() }).strict();
export const SandboxRestartInputSchema = z.object({ component: z.enum(["dispatcher", "llm-hub", "orch-sidecar"]) }).strict();
export const SandboxChildParamsSchema = z.object({ id: z.string().uuid(), source: z.string().regex(/^[A-Za-z0-9._:-]{1,80}$/) });
export const SandboxRolloutParamsSchema = z.object({ id: z.string().uuid() });
export const SandboxOpsLogSchema = z.record(z.string(), z.unknown());
