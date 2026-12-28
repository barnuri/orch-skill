import type { RouteCandidate } from "../../../shared/route-sanity";
import { forwardToDispatcher } from "../proxy";
import type { ProbeProof } from "./route-sanity-service";

export interface HostProbeDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetcher?: typeof fetch;
  readonly timeoutMs: number;
}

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

/**
 * Runs one pinned probe on the dispatcher, never on this host. Sends POST /route-probe through the
 * status-source transport. On abort or timeout sends POST /route-probe/cancel with the same id.
 * Fails closed (null) on any transport, status or shape error.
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
  const cancel = async () => {
    await forwardToDispatcher({ ...base, method: "POST", path: "/route-probe/cancel", body: { id } }).catch(
      () => undefined,
    );
  };
  try {
    if (inner.signal.aborted) return null;
    const request = forwardToDispatcher({
      ...base,
      method: "POST",
      path: "/route-probe",
      body: { id, harness: combo.harness, route: combo.route, provider: combo.provider, model: combo.model },
      signal: inner.signal,
      // The reply comes only when the probe job ends; `timer` above already bounds it.
      connectTimeoutMs: deps.timeoutMs,
    });
    const response = await request;
    if (inner.signal.aborted) return null;
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(`dispatcher ${response.status}${typeof body?.error === "string" ? `: ${body.error}` : ""}`);
    }
    const reply = parseReply(await response.json().catch(() => null), id);
    if (reply === null) return null;
    return { actualModel: reply.actualModel, toolUseOk: reply.toolUseOk };
  } catch (error: unknown) {
    if (inner.signal.aborted) return null;
    throw error instanceof Error ? error : new Error("dispatcher did not answer");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    if (inner.signal.aborted) await cancel();
    inner.abort();
  }
}
