import { useEffect, useState } from "react";
import { streamTaskEvents } from "../../api/sandbox";
import { parseSse, type TaskEvent } from "./sse";

const MAX_EVENTS = 200;
const RECONNECT_MS = 3000;

export type StreamState = "connecting" | "live" | "reconnecting";

/** Follows the event stream of one task. The stream reconnects while the page stays open. */
export function useTaskEvents(taskId: string): { readonly events: readonly TaskEvent[]; readonly stream: StreamState; readonly error: string } {
  const [events, setEvents] = useState<readonly TaskEvent[]>([]);
  const [stream, setStream] = useState<StreamState>("connecting");
  const [error, setError] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    setEvents([]);
    setStream("connecting");
    setError("");
    const run = async (): Promise<void> => {
      let buffer = "";
      try {
        await streamTaskEvents(taskId, (chunk) => {
          setStream("live");
          setError("");
          const parsed = parseSse(buffer + chunk);
          buffer = parsed.rest;
          if (parsed.events.length > 0) setEvents((current) => [...current, ...parsed.events].slice(-MAX_EVENTS));
        }, abort.signal);
      } catch (cause: unknown) {
        if (abort.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "stream failed");
      }
      if (abort.signal.aborted) return;
      setStream("reconnecting");
      timer = setTimeout(() => { void run(); }, RECONNECT_MS);
    };
    void run();
    return () => {
      abort.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [taskId]);

  return { events, stream, error };
}
