import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RunOverview } from "../../shared/types/run-overview";
import { dispatchPath } from "../dispatch-path";
import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";
import type { ServerContext } from "../types/server-context";
import { readRunOverviewHandler, readRunOverviewHtmlHandler } from "./overview-route";

function dispatch(home: string, args: string[]): string {
  const r = spawnSync(process.execPath, [dispatchPath(), ...args], {
    env: { ...process.env, HARNESS_ORCH_HOME: home, ORCH_HEALTH_MONITOR: "0" },
    input: "",
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`dispatch ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim().split("\n").pop() ?? "";
}

describe("GET /api/runs/{id}/overview", () => {
  test("returns the overview JSON for a run with nodes and handoff evidence", async () => {
    const t: TestServerHandle = startTestServer();
    try {
      const id = dispatch(t.home.path, ["run", "start", "json overview"]);
      dispatch(t.home.path, ["node", "add", id, "a", "Node A"]);
      dispatch(t.home.path, ["node", "add", id, "b", "Node B", "--parallel"]);
      const { mkdirSync, writeFileSync } = await import("node:fs");
      mkdirSync(join(t.home.path, "runs", id, "out", "a"), { recursive: true });
      writeFileSync(join(t.home.path, "runs", id, "out", "a", "handoff.md"), "# done\n");

      const res = await t.api(`/api/runs/${id}/overview`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const body = (await res.json()) as RunOverview;
      expect(body.run_id).toBe(id);
      expect(body.title).toBe("json overview");
      expect(body.node_count).toBe(body.nodes.length);
      expect(body.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(["a", "b"]));
      expect(body.handoffs.find((h) => h.id === "a")?.state).toBe("yes");
      expect(body.handoffs.find((h) => h.id === "b")?.state).toBe("missing");
      expect(Array.isArray(body.pull_requests)).toBe(true);
      expect(Array.isArray(body.models)).toBe(true);
      expect(Array.isArray(body.skills)).toBe(true);
    } finally {
      t.stop();
    }
  }, 30_000);

  test("regenerates overview HTML when its build sha differs from the deployed sha", async () => {
    const home = mkdtempSync(join(tmpdir(), "ov-html-"));
    const runs = join(home, "runs");
    const runDir = join(runs, "r1");
    mkdirSync(runDir, { recursive: true });
    mkdirSync(join(home, "deploy"), { recursive: true });
    writeFileSync(join(runDir, "state.json"), JSON.stringify({ run_id: "r1", title: "t", status: "running", nodes: [] }));
    writeFileSync(join(runDir, "overview.html"), "<footer>orch aaaaaaa · deployed old · generated old</footer>");
    writeFileSync(join(home, "deploy", "current.json"), JSON.stringify({ sha: "bbbbbbb0000000000000000000000000000000000", ref: "master", deployed_at: "2026-11-29T00:00:00Z", tests: "passed" }));
    let calls = 0;
    const spawn = async () => {
      calls += 1;
      writeFileSync(join(runDir, "overview.html"), "<footer>orch bbbbbbb · deployed 2026-11-29 · generated 2026-11-29</footer>");
      return { code: 0, stdout: "" };
    };
    const ctx = { paths: { home, runs } } as unknown as ServerContext;
    const response = await readRunOverviewHtmlHandler(ctx, spawn)(new Request("http://x"), { id: "r1" });
    expect(response.status).toBe(200);
    expect(calls).toBe(1);
    expect(await response.text()).toContain("orch bbbbbbb");
  });

  test("404 for an unknown run and 401 without a token", async () => {
    const t = startTestServer();
    try {
      const id = dispatch(t.home.path, ["run", "start", "auth"]);
      expect((await t.api("/api/runs/20260101-000000-zzzz/overview")).status).toBe(404);
      expect((await t.api(`/api/runs/${id}/overview`, {}, false)).status).toBe(401);
    } finally {
      t.stop();
    }
  }, 60_000);

  test("502 when dispatch does not return an overview for the run", async () => {
    const t = startTestServer();
    try {
      const id = dispatch(t.home.path, ["run", "start", "failing dispatch"]);
      const ctx = { paths: { home: t.home.path, runs: join(t.home.path, "runs") } } as unknown as ServerContext;
      const handler = readRunOverviewHandler(ctx, async () => ({ code: 1, stdout: "" }));
      const res = await handler(new Request("http://x"), { id });
      expect(res.status).toBe(502);
      const garbage = readRunOverviewHandler(ctx, async () => ({ code: 0, stdout: "not json" }));
      expect((await garbage(new Request("http://x"), { id })).status).toBe(502);
    } finally {
      t.stop();
    }
  }, 60_000);
});
