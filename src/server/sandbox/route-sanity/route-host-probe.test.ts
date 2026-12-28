import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StatusSourceRegistry } from "../../health/status-sources";
import { forwardToDispatcher } from "../proxy";

const VARIABLE = "ROUTE_PROBE_TEST_TOKEN";

/** Answers after `delayMs`, and rejects as `fetch` does when the signal aborts first. */
const slow = (delayMs: number) =>
  ((_url: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response("{}")), delayMs);
      init.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      });
    })) as unknown as typeof fetch;

test("a caller can wait longer than the default for a reply that comes when the work ends", async () => {
  const home = mkdtempSync(join(tmpdir(), "route-probe-timeout-"));
  try {
    new StatusSourceRegistry(home).create({ id: "agent-dispatcher", name: "d", url: "http://127.0.0.1:9/status", headers_from_env: { Authorization: VARIABLE } });
    const base = { home, env: { [VARIABLE]: "t" }, method: "POST" as const, path: "/route-probe", fetcher: slow(30) };
    expect((await forwardToDispatcher({ ...base, connectTimeoutMs: 5 })).status).toBe(502);
    expect((await forwardToDispatcher({ ...base, connectTimeoutMs: 1_000 })).status).toBe(200);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
