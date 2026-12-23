import { test, expect } from "bun:test";
import { join } from "node:path";
import { autoCleanup, seedHome, runCmdAsync, fakeBin, readJson } from "../helpers";

autoCleanup();
const DISPATCH = join(import.meta.dir, "../../scripts/dispatch.ts");

test("run, node, job, adapter spans share one trace; node span ends once; persisted context survives CLI calls", async () => {
  const got: { path: string; body: any }[] = [];
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(r) {
      const t = await r.text();
      got.push({ path: new URL(r.url).pathname, body: t ? JSON.parse(t) : null });
      return new Response("{}");
    },
  });
  const home = seedHome();
  const bin = fakeBin({ claude: "echo ok" });
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${srv.port}`,
    ORCH_HERDR: "0",
    LLM_HUB_URL: undefined,
  };
  const d = (...a: string[]) => runCmdAsync([process.execPath, DISPATCH, ...a], { home, env });
  await d("run", "start", "Apm", "--id", "apm-1");
  await d("node", "add", "apm-1", "a", "A");
  const job = (await d("node", "dispatch", "apm-1", "a", "claude", "hello")).out.trim();
  expect(job).toMatch(/^\d{14}-/);
  await d("wait", job, "--timeout", "60", "--interval", "0.1");
  await d("run", "sync", "apm-1");
  await d("run", "sync", "apm-1");
  await d("node", "update", "apm-1", "a", "done", "--force", "--reason", "fixture");
  await d("run", "finish", "apm-1", "--force", "--reason", "fixture");
  const spans = got.filter((g) => g.path === "/v1/traces").map((g) => g.body.resourceSpans[0].scopeSpans[0].spans[0]);
  const by = (n: string) => spans.filter((s) => s.name === n);
  for (const n of ["orch.node", "orch.job", "orch.adapter", "orch.run"]) expect(by(n).length, n).toBe(1);
  expect(new Set(spans.map((s) => s.traceId)).size).toBe(1);
  const st = readJson(join(home, "runs", "apm-1", "state.json"));
  expect(by("orch.node")[0].spanId).toBe(st.nodes[0].apm.span_id);
  expect(by("orch.node")[0].parentSpanId).toBe(st.apm.span_id);
  expect(by("orch.job")[0].parentSpanId).toBe(st.nodes[0].apm.span_id);
  expect(by("orch.adapter")[0].parentSpanId).toBe(by("orch.job")[0].spanId);
  const metrics = got.filter((g) => g.path === "/v1/metrics");
  expect(metrics.length).toBe(spans.length);
  srv.stop(true);
}, 120000);

test("traceparent goes only into hub-routed inference headers", async () => {
  const { smartAutoHeaders } = await import("../../core/adapters/spawn.ts");
  const base = {
    ORCH_RUN_ID: "r",
    ORCH_NODE_ID: "n",
    ORCH_NODE_ATTEMPT: "1",
    ORCH_NODE_ROLE: "x",
    TRACEPARENT: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9",
  };
  expect(smartAutoHeaders({ ...base, ORCH_SMART_AUTO_HUB_ROUTE: "1" })).toContain(`traceparent: ${base.TRACEPARENT}`);
  expect(
    smartAutoHeaders({ ...base, OTEL_EXPORTER_OTLP_ENDPOINT: undefined, ORCH_SMART_AUTO_HUB_ROUTE: "1" }).some((h) => h.startsWith("traceparent")),
  ).toBe(false);
  expect(smartAutoHeaders({ ...base, ORCH_SMART_AUTO_HUB_ROUTE: "0" }).some((h) => h.startsWith("traceparent"))).toBe(
    false,
  );
});

test("exporter config and tracing env never reach the adapter subprocess; trusted job still exports", async () => {
  const got: string[] = [];
  const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(r) { await r.text(); got.push(new URL(r.url).pathname); return new Response("{}"); } });
  const home = seedHome();
  const bin = fakeBin({ claude: 'env > "$FAKE_ENV_OUT"' });
  const envOut = join(home, "child-env.txt");
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_ENV_OUT: envOut,
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${srv.port}`,
    OTEL_EXPORTER_OTLP_HEADERS: "authorization=secret",
    TRACESTATE: "x=y",
    BAGGAGE: "k=v",
    ORCH_HERDR: "0",
    LLM_HUB_URL: undefined,
  };
  const d = (...a: string[]) => runCmdAsync([process.execPath, DISPATCH, ...a], { home, env });
  await d("run", "start", "Apm", "--id", "apm-2");
  await d("node", "add", "apm-2", "a", "A");
  const job = (await d("node", "dispatch", "apm-2", "a", "claude", "hi")).out.trim();
  await d("wait", job, "--timeout", "60", "--interval", "0.1");
  const text = await Bun.file(envOut).text();
  for (const k of ["OTEL_", "TRACEPARENT", "TRACESTATE", "BAGGAGE", "ORCH_APM_"]) expect(text, k).not.toContain(k);
  expect(got).toContain("/v1/traces");
  srv.stop(true);
}, 120000);

test("hubNodeSettle sends the persisted node traceparent to the loopback hub only", async () => {
  const seen: { path: string; tp: string | null }[] = [];
  const hub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(r) {
    seen.push({ path: new URL(r.url).pathname, tp: r.headers.get("traceparent") });
    return new Response(JSON.stringify({ worker: "w1", model: "m" }));
  } });
  const home = seedHome();
  const env = { ORCH_HERDR: "0", LLM_HUB_URL: `http://127.0.0.1:${hub.port}`, OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9", TRACEPARENT: undefined };
  const d = (...a: string[]) => runCmdAsync([process.execPath, DISPATCH, ...a], { home, env });
  await d("run", "start", "Apm", "--id", "apm-3");
  await d("node", "add", "apm-3", "a", "A");
  const sp = join(home, "runs", "apm-3", "state.json");
  const apm = { trace_id: "4bf92f3577b34da6a3ce929d0e0e4736", span_id: "00f067aa0ba902b7", flags: "01" };
  // fixture only: a temp-home state seed for a hub node
  const st = readJson(sp);
  st.nodes[0].hub = true; st.nodes[0].worker_identity = "w1"; st.nodes[0].apm = apm;
  await Bun.write(sp, JSON.stringify(st));
  await d("adapter-util", "hub-node-settle", "apm-3", "a", "done");
  const calls = seen.filter((s) => s.path.startsWith("/api/smart-auto"));
  expect(calls.length).toBeGreaterThan(0);
  for (const c of calls) expect(c.tp).toBe("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01");
  hub.stop(true);
}, 120000);
