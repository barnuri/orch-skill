import { AsyncLocalStorage } from "node:async_hooks";

const requestId = new AsyncLocalStorage<string>();
export const TRACE_HEADER = "x-sandbox-trace";
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function traceId(): string {
  return requestId.getStore() ?? crypto.randomUUID();
}

/** Never log a URL, request data, error text or arbitrary caller-supplied headers. */
export function traceRequest<T>(req: Request, fn: () => T): T {
  const supplied = req.headers.get(TRACE_HEADER) ?? "";
  return requestId.run(uuid.test(supplied) ? supplied : crypto.randomUUID(), fn);
}

export function hop(name: string, host?: string) {
  const start = performance.now();
  const trace = traceId();
  return (status: number | null, outcome: string, cacheAgeMs?: number): void => {
    console.info(JSON.stringify({
      at: new Date().toISOString(), trace, hop: name, host: host && /^[a-zA-Z0-9_-]{1,100}$/.test(host) ? host : undefined, status, outcome,
      latency_ms: Math.round(performance.now() - start), cache_age_ms: cacheAgeMs,
      pod_uid: process.env.POD_UID, image: process.env.ORCH_IMAGE_TAG,
    }));
  };
}

export async function timedResponse(name: string, request: () => Promise<Response>, host?: string): Promise<Response> {
  const finish = hop(name, host);
  try {
    const response = await request();
    finish(response.status, response.ok ? "ok" : "http");
    return response;
  } catch (err) {
    finish(null, err instanceof Error && /^(Abort|Timeout)Error$/.test(err.name) ? "timeout" : "error");
    throw err;
  }
}
