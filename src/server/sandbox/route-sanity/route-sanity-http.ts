import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ComboState, RouteCandidate } from "../../../shared/route-sanity";
import type { RoutePreview, RouteSanityPort } from "./route-sanity-port";
import { RouteSanityBusyError, RouteSanityInputError } from "./route-sanity-service";

const readText = (file: string): string => {
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
};

export class RouteSanityUnreachableError extends Error {}

/**
 * The CLI side of the port: every call goes to the running dashboard server of this home, so the CLI
 * and the web page share one guard (one batch at a time, one discovery). No server: fails closed.
 */
export class HttpRouteSanity implements RouteSanityPort {
  constructor(
    private readonly home: string,
    private readonly request: typeof fetch = fetch,
    private readonly baseUrl?: string,
  ) {}

  private base(): string {
    if (this.baseUrl !== undefined) return `${this.baseUrl}/api/sandbox/route-sanity`;
    let port = 6724;
    try {
      port = Number((JSON.parse(readText(join(this.home, "serve.json"))) as { port?: number }).port ?? 6724);
    } catch {
      /* default port */
    }
    return `http://127.0.0.1:${port}/api/sandbox/route-sanity`;
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const token = readText(join(this.home, "serve.token"));
    let res: Response;
    try {
      res = await this.request(`${this.base()}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(token === "" ? {} : { Authorization: `Bearer ${token}` }),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new RouteSanityUnreachableError("the orch server did not answer: nothing runs without it");
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    const error = (json as { error?: unknown } | null)?.error;
    const message = typeof error === "string" ? error : `server answered ${res.status}`;
    if (res.status === 409) throw new RouteSanityBusyError(message);
    if (res.status === 400) throw new RouteSanityInputError(message);
    if (!res.ok) throw new RouteSanityUnreachableError(message);
    return json as T;
  }

  async list(): Promise<{ candidate: RouteCandidate; state: ComboState }[]> {
    return (await this.call<{ rows: { candidate: RouteCandidate; state: ComboState }[] }>("")).rows;
  }
  preview(ids: unknown): Promise<RoutePreview> {
    return this.call("/preview", { ids });
  }
  start(ids: unknown): Promise<RoutePreview> {
    return this.call("/run", { ids });
  }
  async cancel(): Promise<boolean> {
    return (await this.call<{ cancelled: boolean }>("/cancel", {})).cancelled;
  }
  async isRunning(): Promise<boolean> {
    return (await this.call<{ running: boolean }>("")).running;
  }
}
