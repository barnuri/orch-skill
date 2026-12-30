import { TRACE_HEADER, traceId, timedResponse } from "../http/sandbox-trace";
import { sanitizeReason } from "../../shared/route-sanity";
import { jsonResponse } from "../http/responses";
import { resolveDispatcherTarget, SandboxNotConfiguredError } from "./dispatcher-target";

const CONNECT_TIMEOUT_MS = 15_000;
const FORWARD_RESPONSE_HEADERS = ["content-type", "x-chat-id", "cache-control"] as const;

export interface ForwardOptions {
  readonly home: string;
  readonly method: "GET" | "POST" | "PATCH" | "PUT";
  /** Path and query on the dispatcher, such as `/tasks?state=running`. */
  readonly path: string;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  /** How long to wait for the response headers. Raise it for a request the dispatcher answers only when its work ends. */
  readonly connectTimeoutMs?: number;
  /** Extra request headers, e.g. the rollout admin token the caller sent. */
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetcher?: typeof fetch;
}

/** Name, code, message and cause of a fetch error, with the token and other secrets removed. */
function describeFailure(error: unknown, authorization: string): string {
  if (!(error instanceof Error)) return sanitizeReason(String(error).replaceAll(authorization, "[redacted]"));
  const code = (error as { code?: unknown }).code;
  const cause = error.cause instanceof Error ? ` (cause: ${error.cause.message})` : "";
  const text = `${error.name}${typeof code === "string" ? ` ${code}` : ""}: ${error.message}${cause}`;
  return sanitizeReason(text.replaceAll(authorization, "[redacted]"));
}

/**
 * Sends one request to the dispatcher with the server-side token. The body streams back untouched,
 * so Server-Sent Events and chat answers reach the browser as they are produced. Failures become
 * a typed JSON error and never carry the token.
 */
export async function forwardToDispatcher(options: ForwardOptions): Promise<Response> {
  let target;
  try {
    target = resolveDispatcherTarget(options.home, options.env);
  } catch (error: unknown) {
    if (error instanceof SandboxNotConfiguredError) {
      return jsonResponse(503, { error: error.message });
    }
    throw error;
  }
  const connect = new AbortController();
  const timer = setTimeout(() => connect.abort(), options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS);
  const signals = options.signal === undefined ? [connect.signal] : [connect.signal, options.signal];
  const headers = new Headers({ Authorization: target.authorization, Accept: "application/json, text/event-stream" });
  const init: RequestInit = { method: options.method, headers, redirect: "error", signal: AbortSignal.any(signals) };
  for (const [name, value] of Object.entries(options.extraHeaders ?? {})) headers.set(name, value);
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    init.body = JSON.stringify(options.body);
  }
  try {
    headers.set(TRACE_HEADER, traceId());
    const response = await timedResponse("dispatcher-headers", () => (options.fetcher ?? fetch)(`${target.baseUrl}${options.path}`, init));
    const out = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    for (const name of FORWARD_RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value !== null && name !== "cache-control") {
        out.set(name, value);
      }
    }
    if ((response.headers.get("content-type") ?? "").includes("text/event-stream")) {
      out.set("X-Accel-Buffering", "no");
    }
    return new Response(response.body, { status: response.status, headers: out });
  } catch (error: unknown) {
    if (options.signal?.aborted !== true) {
      const route = `${options.method} ${options.path.split("?")[0]}`;
      const why = connect.signal.aborted ? "no reply headers in time" : describeFailure(error, target.authorization);
      console.warn(`dispatcher request failed: ${route}: ${why}`);
    }
    return jsonResponse(502, { error: "the agent-sandbox dispatcher did not answer" });
  } finally {
    clearTimeout(timer);
  }
}
