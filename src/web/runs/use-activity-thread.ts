import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import { mergeActivity, type ActivityEnvelope, type ActivityMessage } from "../lib/owner-activity";

interface Thread {
  key: string;
  messages: ActivityMessage[];
  /** Cursor of the next older page; null once the session start is loaded. */
  older: string | null;
  started: boolean;
}

export interface ActivityThread {
  messages: ActivityMessage[];
  hasOlder: boolean;
  loadingOlder: boolean;
  loadOlder: () => Promise<void>;
}

const empty = (key: string): Thread => ({ key, messages: [], older: null, started: false });

/**
 * The full owner-session conversation: every live window is merged into what was already seen,
 * `loadOlder` pages back with `?before=<seq>` to the session start, and a live window that jumped
 * past the known messages (more new messages than one window) is back-filled the same way.
 */
export function useActivityThread(runId: string, nodeId: string, body: ActivityEnvelope | null): ActivityThread {
  const key = `${runId}:${nodeId}`;
  const [thread, setThread] = useState<Thread>(() => empty(key));
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [gap, setGap] = useState<string | null>(null);
  const current = thread.key === key ? thread : empty(key);
  const known = useRef(current.messages);
  known.current = current.messages;

  useEffect(() => {
    if (body === null || body.state !== "ok") {
      return;
    }
    const before = known.current;
    const ids = new Set(before.map((m) => m.id));
    const jumped = before.length > 0 && body.messages.length > 0 && !body.messages.some((m) => ids.has(m.id)) && (body.older ?? null) !== null;
    setThread((prev) => {
      const base = prev.key === key ? prev : empty(key);
      return { key, messages: mergeActivity(base.messages, body.messages, "newer"), older: base.started ? base.older : (body.older ?? null), started: true };
    });
    if (jumped) {
      setGap(body.older ?? null);
    }
  }, [body, key]);

  useEffect(() => {
    if (gap === null) {
      return;
    }
    let stop = false;
    void (async () => {
      const page = await api.getNodeActivity(runId, nodeId, gap);
      if (stop || page.kind !== "ok") {
        setGap(null);
        return;
      }
      const ids = new Set(known.current.map((m) => m.id));
      const overlaps = page.body.messages.some((m) => ids.has(m.id));
      setThread((prev) => (prev.key === key ? { ...prev, messages: mergeActivity(prev.messages, page.body.messages, "older") } : prev));
      setGap(overlaps ? null : (page.body.older ?? null));
    })();
    return () => {
      stop = true;
    };
  }, [gap, key, runId, nodeId]);

  const older = current.older;
  const loadOlder = useCallback(async (): Promise<void> => {
    if (older === null || loadingOlder) {
      return;
    }
    setLoadingOlder(true);
    try {
      const page = await api.getNodeActivity(runId, nodeId, older);
      if (page.kind === "ok") {
        setThread((prev) => (prev.key === key ? { ...prev, messages: mergeActivity(prev.messages, page.body.messages, "older"), older: page.body.older ?? null } : prev));
      }
    } finally {
      setLoadingOlder(false);
    }
  }, [older, loadingOlder, runId, nodeId, key]);

  return { messages: current.messages, hasOlder: older !== null, loadingOlder, loadOlder };
}
