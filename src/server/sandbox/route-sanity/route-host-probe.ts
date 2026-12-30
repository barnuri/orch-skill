import type { RouteCandidate } from "../../../shared/route-sanity";
import { forwardToDispatcher } from "../proxy";
import type { ProbeProof } from "./route-sanity-service";

export interface HostProbeDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetcher?: typeof fetch;
  readonly timeoutMs: number;
  /** Wait between two calls of the same probe. */
  readonly pollMs?: number;
}

const POLL_MS = 2_000;
/** Statuses of a lost or interrupted connection: the same call is safe to repeat. */
const TRANSIENT = new Set([502, 503, 504]);

/** Reply of POST /route-probe. */
interface ProbeReply {
  readonly id: string;
  readonly actualModel: string | null;
  readonly toolUseOk: boolean;
  readonly reason: string;
}

function parseReply(value: unknown, id: string): ProbeReply | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.id !== id || typeof v.toolUseOk !== "boolean" || typeof v.reason !== "string") return null;
  if (v.actualModel !== null && typeof v.actualModel !== "string") return null;
  return { id, actualModel: v.actualModel, toolUseOk: v.toolUseOk, reason: v.reason };
}

async function failure(response: Response): Promise<Error> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return new Error(`dispatcher ${response.status}${typeof body?.error === "string" ? `: ${body.error}` : ""}`);
}

/**
 * Runs one pinned probe on the dispatcher, never on this host. Starts it with POST /route-probe/start and reads
 * the outcome with POST /route-probe/result through the status-source transport, so a dropped connection does not
 * lose it. A dispatcher without those calls gets the single POST /route-probe. On abort or timeout sends
 * POST /route-probe/cancel with the same id. Fails closed: null on a bad reply or timeout, a throw on a refusal.
 */
export async function hostProbe(
  home: string,
  combo: RouteCandidate,
  signal: AbortSignal,
  deps: HostProbeDeps,
): Promise<ProbeProof | null> {
  const id = crypto.randomUUID();
  const inner = new AbortController();
  const onAbort = () => inner.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => inner.abort(), deps.timeoutMs);
  const base = { home, env: { ...process.env, ...deps.env }, fetcher: deps.fetcher };
  const request = { id, harness: combo.harness, route: combo.route, provider: combo.provider, model: combo.model };
  const post = (path: string, body: unknown, connectTimeoutMs?: number) =>
    forwardToDispatcher({ ...base, method: "POST", path, body, signal: inner.signal, connectTimeoutMs });
  const pause = () =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(wait);
        inner.signal.removeEventListener("abort", done);
        resolve();
      };
      const wait = setTimeout(done, deps.pollMs ?? POLL_MS);
      inner.signal.addEventListener("abort", done, { once: true });
    });
  const proof = (value: unknown): ProbeProof | null => {
    const reply = parseReply(value, id);
    return reply === null ? null : { actualModel: reply.actualModel, toolUseOk: reply.toolUseOk };
  };
  // The last transport failure, reported when the probe times out without ever getting an answer.
  let lost: Error | null = null;
  const run = async (): Promise<ProbeProof | null> => {
    let started = false;
    while (!inner.signal.aborted) {
      const response = started ? await post("/route-probe/result", { id }) : await post("/route-probe/start", request);
      if (inner.signal.aborted) break;
      if (TRANSIENT.has(response.status)) {
        lost = await failure(response);
      } else if (!started && response.status === 404) {
        // An older dispatcher: the reply comes only when the probe job ends; `timer` above already bounds it.
        const single = await post("/route-probe", request, deps.timeoutMs);
        if (inner.signal.aborted) break;
        if (!single.ok) throw await failure(single);
        return proof(await single.json().catch(() => null));
      } else if (!response.ok) {
        throw await failure(response);
      } else if (!started) {
        started = true;
        lost = null;
      } else if (response.status === 200) {
        try {
          return proof(await response.json());
        } catch (error: unknown) {
          // The connection dropped inside the body, or the body is not JSON: ask again.
          lost = error instanceof Error ? error : new Error("unreadable reply");
        }
      } else {
        lost = null;
      }
      await pause();
    }
    return null;
  };
  try {
    const result = await run();
    if (result === null && lost !== null && inner.signal.aborted && !signal.aborted) throw lost;
    return result;
  } catch (error: unknown) {
    if (signal.aborted) return null;
    if (inner.signal.aborted && lost === null) return null;
    throw error instanceof Error ? error : new Error("dispatcher did not answer");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    if (inner.signal.aborted) {
      await forwardToDispatcher({ ...base, method: "POST", path: "/route-probe/cancel", body: { id } }).catch(
        () => undefined,
      );
    }
    inner.abort();
  }
}
