import { test, expect } from "bun:test";
import {
  endpoint,
  parseTraceparent,
  childOf,
  formatTraceparent,
  recordOperation,
  safeModel,
  outcomeOf,
} from "../../core/apm.ts";
import { hubApi } from "../../core/adapters/hub.ts";

const TP = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00";
function sink() {
  const got: { path: string; body: any; tp: string | null }[] = [];
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(r) {
      const text = await r.text();
      got.push({
        path: new URL(r.url).pathname,
        body: text ? JSON.parse(text) : null,
        tp: r.headers.get("traceparent"),
      });
      return new Response("{}");
    },
  });
  return { got, srv, url: `http://127.0.0.1:${srv.port}` };
}

test("disabled, missing and malformed config export nothing", async () => {
  const s = sink();
  const ctx = childOf(null);
  for (const env of [
    {},
    { OTEL_EXPORTER_OTLP_ENDPOINT: s.url, OTEL_SDK_DISABLED: "true" },
    { OTEL_EXPORTER_OTLP_ENDPOINT: "file:///x" },
    { OTEL_EXPORTER_OTLP_ENDPOINT: "nonsense" },
  ]) {
    expect(endpoint(env)).toBeNull();
    await recordOperation(env, "orch.node", ctx, null, 0, 1, "ok");
  }
  expect(s.got.length).toBe(0);
  s.srv.stop(true);
});

test("outage does not throw or hang", async () => {
  const s = sink();
  const url = s.url;
  s.srv.stop(true);
  await recordOperation({ OTEL_EXPORTER_OTLP_ENDPOINT: url }, "orch.job", childOf(null), null, 0, 1, "error");
});

test("span links to parent, metric is a delta histogram, no free text", async () => {
  const s = sink();
  const parent = parseTraceparent(TP)!;
  expect(childOf(parent).flags).toBe("00");
  const ctx = { ...childOf(parent), flags: "01" };
  expect(ctx.traceId).toBe(parent.traceId);
  expect(ctx.spanId).not.toBe(parent.spanId);
  await recordOperation(
    { OTEL_EXPORTER_OTLP_ENDPOINT: s.url + "/" },
    "orch.adapter",
    ctx,
    parent,
    1000,
    3500,
    "quota",
    "sk-secret prompt text",
  );
  const span = s.got.find((g) => g.path === "/v1/traces")!.body.resourceSpans[0].scopeSpans[0].spans[0];
  expect(span.parentSpanId).toBe(parent.spanId);
  expect(span.name).toBe("orch.adapter");
  const mp = s.got.find((g) => g.path === "/v1/metrics")!.body.resourceMetrics[0];
  const h = mp.scopeMetrics[0].metrics[0];
  expect(h.name).toBe("agent.operation.duration");
  expect(h.unit).toBe("s");
  expect(h.histogram.aggregationTemporality).toBe(1);
  expect(h.histogram.dataPoints[0]).toMatchObject({ count: "1", sum: 2.5, bucketCounts: ["1"], explicitBounds: [] });
  const all = JSON.stringify(s.got.map((g) => g.body));
  expect(all).not.toContain("secret");
  expect(all).toContain('"unknown"');
  expect(all).toContain('"orch-skill"');
  s.srv.stop(true);
});

test("validation and helpers", () => {
  expect(parseTraceparent("00-" + "0".repeat(32) + "-00f067aa0ba902b7-01")).toBeNull();
  expect(parseTraceparent("garbage")).toBeNull();
  expect(formatTraceparent(parseTraceparent(TP)!)).toBe(TP);
  expect(safeModel("gpt-5.1")).toBe("gpt-5.1");
  expect(safeModel("a b")).toBe("unknown");
  expect(outcomeOf(0)).toBe("ok");
  expect(outcomeOf(124)).toBe("timeout");
  expect(outcomeOf(1)).toBe("error");
});

test("unsampled flags: no trace span, metric kept", async () => {
  const s = sink();
  const ctx = parseTraceparent(TP)!; // flags 00
  await recordOperation({ OTEL_EXPORTER_OTLP_ENDPOINT: s.url }, "orch.job", ctx, null, 0, 1, "ok");
  expect(s.got.map((g) => g.path)).toEqual(["/v1/metrics"]);
  s.srv.stop(true);
});

test("hubApi continues the trace to the internal hub only when a parent exists", async () => {
  const s = sink();
  const on = { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:9" };
  await hubApi({ LLM_HUB_URL: s.url, TRACEPARENT: TP, ...on }, "POST", "/api/smart-auto/outcome", "{}");
  await hubApi({ LLM_HUB_URL: s.url, ...on }, "POST", "/api/smart-auto/outcome", "{}");
  await hubApi({ LLM_HUB_URL: s.url, TRACEPARENT: TP }, "POST", "/api/smart-auto/outcome", "{}");
  await hubApi({ LLM_HUB_URL: s.url, TRACEPARENT: TP, ...on, OTEL_SDK_DISABLED: "true" }, "POST", "/api/smart-auto/outcome", "{}");
  expect(s.got[0]!.tp).toBe(TP); // the exact exported parent, no phantom child
  expect(s.got[1]!.tp).toBeNull();
  expect(s.got[2]!.tp).toBeNull(); // disabled: no injection
  expect(s.got[3]!.tp).toBeNull();
  s.srv.stop(true);
});
