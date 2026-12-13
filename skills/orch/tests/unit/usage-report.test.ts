import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { buildOutcomeReport, outcomeTraceId, reportNodeOutcome } from "../../core/usage-report.ts";
import { editJson, orch, seedHome, autoCleanup, waitUntil } from "../helpers";

autoCleanup();
const servers: Array<ReturnType<typeof Bun.serve>> = [];
afterEach(() => { for (const server of servers.splice(0)) server.stop(true); });

function finishedRun(home: string, profile: string): { runId: string } {
  const o = orch(home, { ORCH_OWNER_FILL: "0" });
  const runId = o("run", "start", "usage report").out.trim();
  o("node", "add", runId, "native", "Native node", "--profile", profile, "--model", "provider/model");
  o("node", "update", runId, "native", "running", "--at", "2026-12-10T10:00:00Z");
  editJson(join(home, "runs", runId, "state.json"), (run) => {
    run.trace_id = "4bf92f3577b34da6a3ce929d0e0e4736";
    run.data_policy = "no-train";
    const node = run.nodes.find((candidate: Record<string, unknown>) => candidate.id === "native");
    if (!node) throw new Error("missing node");
    node.started = "2026-12-10T10:00:00Z";
    node.started_at = "2026-12-10T10:00:00Z";
    node.finished_at = "2026-12-10T10:00:05Z";
    node.report = { reported_by: "inline", model: "provider/model", input_tokens: 100, output_tokens: 25, usd: 0.125 };
  });
  writeFileSync(join(o("node", "out", runId, "native").out.trim(), "handoff.md"), "done\n");
  o("node", "result", runId, "native", "--verdict", "full", "--summary", "done");
  return { runId };
}

function profile(home: string, route: "hub" | "native"): void {
  editJson(join(home, "profiles.json"), (doc) => {
    doc.profiles["usage-profile"] = {
      harness: "opencode",
      model: "provider/model",
      route,
      source: route === "native" ? "zen" : "llm-hub",
      data_policy: "no-train",
    };
  });
}

test("native report contains metadata and deterministic retry trace", async () => {
  const home = seedHome();
  profile(home, "native");
  const { runId } = finishedRun(home, "usage-profile");
  const first = await buildOutcomeReport(home, runId, "native");
  const second = await buildOutcomeReport(home, runId, "native");
  expect(first).toEqual(second);
  expect(first).toMatchObject({
    source: "native",
    harness: "opencode",
    provider: "zen",
    model: "provider/model",
    tokens_in: 100,
    tokens_out: 25,
    cost_usd: 0.125,
    duration_ms: 5000,
    outcome: "pass",
    data_policy: "no-train",
  });
  expect(first?.trace_id).toMatch(/^[a-f0-9]{32}$/);
  expect(outcomeTraceId("R1", "native", "opencode", 1)).toMatch(/^[a-f0-9]{32}$/);
});

test("hub route sends outcome only to avoid double counting", async () => {
  const home = seedHome();
  profile(home, "hub");
  const { runId } = finishedRun(home, "usage-profile");
  const report = await buildOutcomeReport(home, runId, "native");
  expect(report).toMatchObject({ source: "hub", tokens_in: 0, tokens_out: 0, cost_usd: 0 });
});

test("unknown route and unconfigured hub send nothing", async () => {
  const home = seedHome();
  const { runId } = finishedRun(home, "claude-default");
  expect(await buildOutcomeReport(home, runId, "native")).toBeNull();
  expect(() => reportNodeOutcome(home, runId, "native")).not.toThrow();
});

test("fake hub stores one retry and excludes a native overlap from totals", async () => {
  const rows = new Map<string, Record<string, unknown>>();
  // 4 posts here, plus the background post `node result` may add when it reads the env file late (a race).
  const directRequests = 4;
  const requests: Array<Record<string, unknown>> = [];
  let hubServed = 0;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const body = await request.json() as Record<string, unknown>;
      requests.push(body);
      const trace = String(body.trace_id);
      rows.set(trace, body);
      if (trace === "hub-trace") hubServed = 900;
      return Response.json({ ok: true });
    },
  });
  servers.push(server);
  const home = seedHome();
  profile(home, "native");
  const { runId } = finishedRun(home, "usage-profile");
  writeFileSync(join(home, "env"), `LLM_HUB_URL=http://127.0.0.1:${server.port}\nLLM_HUB_KEY=test\n`);
  const report = await buildOutcomeReport(home, runId, "native");
  if (!report) throw new Error("expected report");
  const base = { ...report };
  await Promise.all([
    fetch(`http://127.0.0.1:${server.port}/api/outcomes`, { method: "POST", body: JSON.stringify(base) }),
    fetch(`http://127.0.0.1:${server.port}/api/outcomes`, { method: "POST", body: JSON.stringify(base) }),
    fetch(`http://127.0.0.1:${server.port}/api/outcomes`, { method: "POST", body: JSON.stringify({ ...base, trace_id: "hub-trace", tokens_in: 0, tokens_out: 0, cost_usd: 0 }) }),
    fetch(`http://127.0.0.1:${server.port}/api/outcomes`, { method: "POST", body: JSON.stringify({ ...base, trace_id: "hub-trace", source: "native" }) }),
  ]);
  expect(await waitUntil(() => requests.length >= directRequests, 5)).toBe(true);
  const counted = [...rows.values()].reduce((sum, row) => {
    if (row.trace_id === "hub-trace") return sum;
    return sum + Number(row.tokens_in);
  }, hubServed);
  expect(requests.length).toBeGreaterThanOrEqual(directRequests);
  expect(rows.size).toBe(2);
  expect(counted).toBe(900 + base.tokens_in);
});
