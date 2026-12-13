import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SandboxChatRow, SandboxSession } from "../../../shared/dto/sandbox-chat";
import { ApiFailure } from "../../api/queries";
import { hostQueryKey } from "../../api/hosts";
import type { NonOk } from "../../api/result";
import { chatSessionsApi, streamQuestionAnswer, streamSessionMessage } from "../../api/sandbox-chat";
import type { Message } from "../../lib/chat-types";
import { pendingQuestion } from "../../chats/question-hooks";
import { applyEvent, anyStreaming, rowToMessage, settleRows, type SessionEvent } from "./chat-session-events";
import { sandboxErrorText } from "./sandbox-error";

export const SESSION_POLL_MS = 2000;
const LIST_POLL_MS = 5000;

export function useChatSessionList(): {
  readonly state: "loading" | "error" | "ready";
  readonly message: string;
  readonly sessions: readonly SandboxSession[];
  readonly refetch: () => void;
} {
  const query = useQuery({
    queryKey: [`${hostQueryKey()}:sandbox-chat-sessions`],
    queryFn: async (): Promise<SandboxSession[]> => {
      const result = await chatSessionsApi.list();
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
    refetchInterval: LIST_POLL_MS,
  });
  const refetch = (): void => void query.refetch();
  if (query.data !== undefined) return { state: "ready", message: "", sessions: query.data, refetch };
  if (query.error !== null) return { state: "error", message: sandboxErrorText(query.error.message), sessions: [], refetch };
  return { state: "loading", message: "", sessions: [], refetch };
}

export interface SessionThread {
  readonly state: "loading" | "error" | "ready";
  readonly message: string;
  readonly session: SandboxSession | null;
  readonly rows: readonly SandboxChatRow[];
  readonly messages: Message[];
  readonly busy: boolean;
  readonly error: string;
  readonly pending: ReturnType<typeof pendingQuestion>;
  readonly send: (text: string) => Promise<string | null>;
  readonly answer: (qid: string, answers: string[][] | null) => Promise<string | null>;
  readonly setRepos: (repos: readonly string[]) => Promise<string | null>;
  readonly refetch: () => void;
}

/**
 * One session: fetched on open (reload-safe), polled while the dispatcher says it runs, and merged live
 * from the SSE events of the turn this page started.
 */
export function useSessionThread(id: string, onChanged: () => void = () => undefined): SessionThread {
  const [rows, setRows] = useState<readonly SandboxChatRow[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);

  const query = useQuery({
    queryKey: [`${hostQueryKey()}:sandbox-chat-session`, id],
    queryFn: async () => {
      const result = await chatSessionsApi.get(id);
      if (result.kind !== "ok") throw new ApiFailure(result as NonOk);
      return result.body;
    },
  });

  const refetchSession = query.refetch;
  const polling = !streaming && (query.data?.session.running === true || anyStreaming(query.data?.messages ?? []));
  useEffect(() => {
    if (!polling) return undefined;
    const timer = setInterval(() => { void refetchSession(); }, SESSION_POLL_MS);
    return () => clearInterval(timer);
  }, [polling, refetchSession]);

  useEffect(() => {
    abort.current?.abort();
    streamingRef.current = false;
    setStreaming(false);
    setError("");
    setRows([]);
  }, [id]);

  useEffect(() => {
    if (query.data !== undefined && !streamingRef.current) setRows(query.data.messages);
  }, [query.data, query.dataUpdatedAt]);

  useEffect(() => () => abort.current?.abort(), []);

  const turn = useCallback(
    (start: (onEvent: (event: SessionEvent) => void, signal: AbortSignal) => Promise<void>): Promise<string | null> => {
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      streamingRef.current = true;
      setStreaming(true);
      setError("");
      return new Promise((resolve) => {
        let settled = false;
        const settle = (value: string | null): void => {
          if (!settled) {
            settled = true;
            resolve(value);
          }
        };
        const onEvent = (event: SessionEvent): void => {
          settle(null);
          if (event.kind === "error") setError(event.message);
          else setRows((current) => applyEvent(current, event));
        };
        start(onEvent, controller.signal)
          .catch((cause: unknown) => {
            if (controller.signal.aborted) return;
            const message = cause instanceof Error ? cause.message : "The chat failed.";
            settle(message);
            setError(message);
            setRows((current) => settleRows(current, "error"));
          })
          .finally(() => {
            settle(null);
            if (abort.current !== controller) return;
            streamingRef.current = false;
            setStreaming(false);
            void query.refetch();
            onChanged();
          });
      });
    },
    [query, onChanged],
  );

  const send = useCallback((text: string) => turn((onEvent, signal) => streamSessionMessage(id, text, onEvent, signal)), [turn, id]);
  const answer = useCallback((qid: string, answers: string[][] | null) => turn((onEvent, signal) => streamQuestionAnswer(id, qid, answers, onEvent, signal)), [turn, id]);

  const setRepos = useCallback(
    async (repos: readonly string[]): Promise<string | null> => {
      const result = await chatSessionsApi.patch(id, { repos });
      if (result.kind === "ok") {
        void query.refetch();
        onChanged();
        return null;
      }
      return result.kind === "error" ? (result.body?.error ?? `could not change the repositories (${result.status})`) : "could not change the repositories";
    },
    [id, query, onChanged],
  );

  const messages = useMemo(() => rows.map(rowToMessage), [rows]);
  const pending = useMemo(() => pendingQuestion(messages), [messages]);
  const session = query.data?.session ?? null;
  const busy = streaming || session?.running === true || anyStreaming(rows);
  const refetch = (): void => void query.refetch();

  if (query.data === undefined && query.error !== null) {
    return { state: "error", message: sandboxErrorText(query.error.message), session, rows, messages, busy, error, pending, send, answer, setRepos, refetch };
  }
  if (query.data === undefined) return { state: "loading", message: "", session, rows, messages, busy, error, pending, send, answer, setRepos, refetch };
  return { state: "ready", message: "", session, rows, messages, busy, error, pending, send, answer, setRepos, refetch };
}
