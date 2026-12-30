import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RouteCandidate } from "../../../shared/route-sanity";
import { StatusSourceRegistry } from "../../health/status-sources";
import { forwardToDispatcher } from "../proxy";
import { hostProbe } from "./route-host-probe";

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

const combo = { harness: "freehand", route: "hub", provider: "groq", model: "groq/m" } as RouteCandidate;

/** A registered dispatcher whose replies come from `answer`, which gets the path and the probe id. */
async function withDispatcher(
  answer: (path: string, id: string) => Response,
  run: (probe: (timeoutMs?: number) => ReturnType<typeof hostProbe>, paths: string[]) => Promise<void>,
) {
  const home = mkdtempSync(join(tmpdir(), "route-probe-poll-"));
  const paths: string[] = [];
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    new StatusSourceRegistry(home).create({ id: "agent-dispatcher", name: "d", url: "http://127.0.0.1:9/status", headers_from_env: { Authorization: VARIABLE } });
    const fetcher = (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      paths.push(path);
      return answer(path, (JSON.parse(String(init.body)) as { id: string }).id);
    }) as unknown as typeof fetch;
    const probe = (timeoutMs = 5_000) =>
      hostProbe(home, combo, new AbortController().signal, { env: { [VARIABLE]: "t" }, fetcher, timeoutMs, pollMs: 1 });
    await run(probe, paths);
  } finally {
    warn.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
}

const reply = (id: string) => Response.json({ id, actualModel: "groq/m", toolUseOk: true, reason: "ok" });

test("a dropped connection while starting or reading does not lose the result", async () => {
  let starts = 0;
  let reads = 0;
  await withDispatcher(
    (path, id) => {
      if (path === "/route-probe/start") {
        if (starts++ === 0) throw new Error("socket closed");
        return Response.json({ id }, { status: 202 });
      }
      reads++;
      if (reads === 1) throw new Error("socket closed");
      if (reads === 2) return new Response('{"id":', { status: 200 });
      if (reads === 3) return Response.json({ id }, { status: 202 });
      return reply(id);
    },
    async (probe, paths) => {
      expect(await probe()).toEqual({ actualModel: "groq/m", toolUseOk: true });
      expect(paths.filter((p) => p === "/route-probe/start")).toHaveLength(2);
      expect(paths.filter((p) => p === "/route-probe/result")).toHaveLength(4);
      expect(paths).not.toContain("/route-probe/cancel");
    },
  );
});

test("an older dispatcher without start gets the single call", async () => {
  await withDispatcher(
    (path, id) => (path === "/route-probe" ? reply(id) : new Response("{}", { status: 404 })),
    async (probe, paths) => {
      expect(await probe()).toEqual({ actualModel: "groq/m", toolUseOk: true });
      expect(paths).toEqual(["/route-probe/start", "/route-probe"]);
    },
  );
});

test("a dispatcher that never answers, or forgot the probe, fails with its status", async () => {
  await withDispatcher(
    () => {
      throw new Error("refused");
    },
    async (probe, paths) => {
      await expect(probe(30)).rejects.toThrow("dispatcher 502");
      expect(paths).toContain("/route-probe/cancel");
    },
  );
  await withDispatcher(
    (path, id) =>
      path === "/route-probe/start"
        ? Response.json({ id }, { status: 202 })
        : Response.json({ error: "unknown_probe" }, { status: 404 }),
    async (probe) => {
      await expect(probe()).rejects.toThrow("dispatcher 404: unknown_probe");
    },
  );
});

test("the swallowed connection error is logged without the token", async () => {
  const home = mkdtempSync(join(tmpdir(), "route-probe-log-"));
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    new StatusSourceRegistry(home).create({ id: "agent-dispatcher", name: "d", url: "http://127.0.0.1:9/status", headers_from_env: { Authorization: VARIABLE } });
    const fetcher = (async () => {
      throw Object.assign(new Error("socket closed for Bearer secret-token-1"), { code: "ECONNRESET" });
    }) as unknown as typeof fetch;
    const response = await forwardToDispatcher({ home, env: { [VARIABLE]: "Bearer secret-token-1" }, method: "POST", path: "/route-probe/result?x=1", fetcher });
    expect(response.status).toBe(502);
    const line = String(warn.mock.calls[0]?.[0]);
    expect(line).toContain("POST /route-probe/result: Error ECONNRESET: socket closed");
    expect(line).not.toContain("secret-token-1");
    expect(line).not.toContain("x=1");
  } finally {
    warn.mockRestore();
    rmSync(home, { recursive: true, force: true });
  }
});
