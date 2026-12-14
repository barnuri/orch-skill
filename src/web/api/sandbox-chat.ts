import type { z } from "zod";
import {
  SandboxSessionDetailSchema,
  SandboxSessionListSchema,
  SandboxSessionSchema,
  SandboxSessionTaskReplySchema,
  type SandboxSession,
  type SandboxSessionDetail,
  type SandboxSessionTaskReply,
} from "../../shared/dto/sandbox-chat";
import { parseSessionEvents, type SessionEvent } from "../pages/sandbox/chat-session-events";
import { api } from "./client";
import { sandboxApiBase, selectedHostSnapshot } from "./hosts";
import type { ApiResult } from "./result";
import { getToken } from "./token";

function typed<T>(schema: unknown): z.ZodType<T> {
  return schema as z.ZodType<T>;
}

const listSchema = typed<z.infer<typeof SandboxSessionListSchema>>(SandboxSessionListSchema);
const sessionSchema = typed<SandboxSession>(SandboxSessionSchema);
const detailSchema = typed<SandboxSessionDetail>(SandboxSessionDetailSchema);
const taskReplySchema = typed<SandboxSessionTaskReply>(SandboxSessionTaskReplySchema);

const base = (): string => `${sandboxApiBase(selectedHostSnapshot().id)}/sandbox/chat/sessions`;
const one = (id: string): string => `${base()}/${encodeURIComponent(id)}`;

/** The typed client of `/api/sandbox/chat/sessions`. */
export const chatSessionsApi = {
  async list(): Promise<ApiResult<SandboxSession[]>> {
    const result = await api.request("GET", base(), listSchema, { quiet: true });
    return result.kind === "ok" ? { ...result, body: result.body.sessions } : result;
  },
  create: (repos: readonly string[], title?: string): Promise<ApiResult<SandboxSession>> =>
    api.request("POST", base(), sessionSchema, { body: title === undefined ? { repos } : { repos, title } }),
  get: (id: string): Promise<ApiResult<SandboxSessionDetail>> => api.request("GET", one(id), detailSchema, { quiet: true }),
  patch: (id: string, change: { readonly repos?: readonly string[]; readonly title?: string }): Promise<ApiResult<SandboxSession>> =>
    api.request("PATCH", one(id), sessionSchema, { body: change }),
  createTask: (id: string, title?: string): Promise<ApiResult<SandboxSessionTaskReply>> =>
    api.request("POST", `${one(id)}/task`, taskReplySchema, { body: title === undefined ? {} : { title } }),
};

export class SessionStreamError extends Error {}

async function failureMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string") return body.error;
    if (body.error !== null && typeof body.error === "object" && typeof (body.error as { message?: unknown }).message === "string") {
      return (body.error as { message: string }).message;
    }
  } catch {
    // keep the HTTP status
  }
  return `HTTP ${res.status}`;
}

/**
 * Posts to a streaming session route and hands every `row`, `delta`, `done` and `error` event to `onEvent`.
 * Throws SessionStreamError on a non-2xx answer. An `error` event is delivered, not thrown.
 */
export async function streamSessionRoute(route: string, body: unknown, onEvent: (event: SessionEvent) => void, signal: AbortSignal): Promise<void> {
  const headers = new Headers({ Accept: "text/event-stream", "Content-Type": "application/json" });
  const token = getToken();
  if (token !== null) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`${base()}${route}`, { method: "POST", headers, body: JSON.stringify(body), cache: "no-store", signal });
  if (!res.ok) throw new SessionStreamError(await failureMessage(res));
  if (res.body === null) return;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    const parsed = parseSessionEvents(buffer + next.value);
    buffer = parsed.rest;
    parsed.events.forEach(onEvent);
  }
  parseSessionEvents(`${buffer}\n\n`).events.forEach(onEvent);
}

export const streamSessionMessage = (id: string, text: string, onEvent: (event: SessionEvent) => void, signal: AbortSignal): Promise<void> =>
  streamSessionRoute(`/${encodeURIComponent(id)}/messages`, { text }, onEvent, signal);

export const streamQuestionAnswer = (id: string, qid: string, answers: string[][] | null, onEvent: (event: SessionEvent) => void, signal: AbortSignal): Promise<void> =>
  streamSessionRoute(`/${encodeURIComponent(id)}/questions/${encodeURIComponent(qid)}`, { answers }, onEvent, signal);
