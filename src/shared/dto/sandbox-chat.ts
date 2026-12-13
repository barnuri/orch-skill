import { z } from "zod";

import { SandboxGroupCreatedSchema } from "./sandbox";

const repoName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/, "repo must be owner/name").max(200);
const idPattern = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/);

export const CHAT_SESSION_REPOS_MAX = 6;
export const CHAT_TEXT_MAX = 20_000;
export const CHAT_TITLE_MAX = 200;

export const SandboxSessionIdParamsSchema = z.object({ id: idPattern });
export const SandboxQuestionParamsSchema = z.object({ id: idPattern, qid: idPattern });

/** `POST /chat/sessions`. Every repo must be on the allow-list (the dispatcher answers 403 otherwise). */
export const SandboxSessionCreateSchema = z
  .object({
    repos: z.array(repoName).min(1).max(CHAT_SESSION_REPOS_MAX),
    title: z.string().trim().min(1).max(CHAT_TITLE_MAX).optional(),
  })
  .strict();

/** `PATCH /chat/sessions/:id`: the repo set applies to the next turn. */
export const SandboxSessionPatchSchema = z
  .object({
    repos: z.array(repoName).min(1).max(CHAT_SESSION_REPOS_MAX).optional(),
    title: z.string().trim().min(1).max(CHAT_TITLE_MAX).optional(),
  })
  .strict();

export const SandboxSessionMessageSchema = z.object({ text: z.string().trim().min(1).max(CHAT_TEXT_MAX) }).strict();

/** `null` skips the question. One list of chosen labels (or typed text) per question otherwise. */
export const SandboxQuestionAnswerSchema = z
  .object({ answers: z.array(z.array(z.string().max(CHAT_TEXT_MAX)).max(50)).max(20).nullable() })
  .strict();

export const SandboxSessionTaskInputSchema = z.object({ title: z.string().trim().min(1).max(CHAT_TITLE_MAX).optional() }).strict();

export const SandboxSessionSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  repos: z.array(z.string()),
  created: z.string().nullable().optional(),
  last_activity: z.string().nullable().optional(),
  running: z.boolean(),
  waiting: z.boolean(),
});

export const SANDBOX_ROW_STATUSES = ["streaming", "done", "error", "stopped"] as const;

/** One transcript row: the orch MessageDto subset the chat components render. `parts` is parsed by `parseParts`. */
export const SandboxChatRowSchema = z.looseObject({
  id: z.string(),
  chat_id: z.string(),
  role: z.enum(["user", "assistant", "tool"]),
  content: z.string(),
  status: z.enum(SANDBOX_ROW_STATUSES),
  error: z.string().nullable().optional(),
  model_used: z.string().nullable().optional(),
  input_tokens: z.number().optional(),
  output_tokens: z.number().optional(),
  cost_usd: z.number().nullable().optional(),
  started_at: z.string().nullable().optional(),
  finished_at: z.string().nullable().optional(),
  created_at: z.string(),
  parts: z.array(z.unknown()).nullable().optional(),
  attachments: z.array(z.unknown()).optional(),
});

export const SandboxSessionListSchema = z.object({ sessions: z.array(SandboxSessionSchema) });
export const SandboxSessionDetailSchema = z.object({ session: SandboxSessionSchema, messages: z.array(SandboxChatRowSchema) });

/** The reply of `POST /chat/sessions/:id/task`: the single shape for one repo, the group shape for two or more. */
export const SandboxSessionTaskReplySchema = z.union([
  SandboxGroupCreatedSchema,
  z.looseObject({ id: z.string(), issue_url: z.string().nullable().optional() }),
]);

export type SandboxSession = z.infer<typeof SandboxSessionSchema>;
export type SandboxChatRow = z.infer<typeof SandboxChatRowSchema>;
export type SandboxSessionDetail = z.infer<typeof SandboxSessionDetailSchema>;
export type SandboxSessionTaskReply = z.infer<typeof SandboxSessionTaskReplySchema>;
