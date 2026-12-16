import { z } from "zod";

/** `GET /results` on the dispatcher (agent-sandbox src/results/schema.ts). Contract fixtures: src/server/sandbox/contract/results-*.json. */
export const RESULT_KINDS = ["prs", "commits", "closed"] as const;
export const ResultKindSchema = z.enum(RESULT_KINDS);
export type ResultKind = z.infer<typeof ResultKindSchema>;

export const RESULTS_PAGE_SIZE = 30;

export const SandboxResultsQuerySchema = z.object({
  kind: ResultKindSchema.optional(),
  repo: z.string().max(200).optional(),
  source: z.string().max(200).optional(),
  q: z.string().max(200).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  test_repo: z.enum(["all", "only", "hide"]).optional(),
  cursor: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type SandboxResultsQuery = z.infer<typeof SandboxResultsQuerySchema>;

export const AutoMergeInfoSchema = z.object({
  rule: z.string(),
  merged_at: z.string().nullable(),
  method: z.string().nullable(),
  task_id: z.string(),
  revert_pr: z.object({ number: z.number(), url: z.string() }).nullable(),
});

export const ResultItemSchema = z.object({
  task_id: z.string(),
  repo: z.string(),
  pr_number: z.number().int().positive(),
  pr_url: z.string(),
  title: z.string(),
  branch: z.string().nullable(),
  base: z.string().nullable(),
  origin: z.object({ kind: z.enum(["task", "chat"]), task_id: z.string(), chat_id: z.string().nullable() }),
  source: z.string().nullable(),
  model: z.string().nullable(),
  opened_at: z.string(),
  size: z.object({ additions: z.number(), deletions: z.number(), files: z.number() }).nullable(),
  ci: z.enum(["passing", "failing", "pending", "unknown"]),
  tests_passed: z.boolean().nullable(),
  subtasks: z.number().int().nonnegative().nullable(),
  state: z.enum(["open", "merged", "closed"]),
  closed_at: z.string().nullable(),
  merged_by: z.string().nullable(),
  commit: z.object({ sha: z.string(), short: z.string(), message: z.string(), url: z.string() }).nullable(),
  auto_merge: AutoMergeInfoSchema.nullable(),
  /** True when the repo matches a test-repo pattern. */
  test_repo: z.boolean().default(false),
  isTest: z.boolean().optional(),
});

export const ResultsPageSchema = z.object({
  kind: ResultKindSchema,
  generated_at: z.string(),
  items: z.array(ResultItemSchema),
  counts: z.object({ prs: z.number(), commits: z.number(), closed: z.number() }),
  total: z.number(),
  next_cursor: z.number().nullable(),
  unreadable: z.number(),
  /** Test-repo items left out by `test_repo=hide`. Absent on an older dispatcher. */
  hidden_test: z.number().optional(),
  repos: z.array(z.string()),
  sources: z.array(z.string()),
});
export type ResultItem = z.infer<typeof ResultItemSchema>;
export type ResultsPage = z.infer<typeof ResultsPageSchema>;
