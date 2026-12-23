// APM1 telemetry (contract: apm-contract.md). Off unless OTEL_EXPORTER_OTLP_ENDPOINT is set and
// OTEL_SDK_DISABLED is not "true". Fixed operation names, no free text, no retries, bounded timeout.
import { randomBytes } from "node:crypto";

type Env = Record<string, string | undefined>;
export type Outcome = "ok" | "error" | "quota" | "timeout" | "cancelled";
export const OPERATIONS = ["orch.run", "orch.node", "orch.job", "orch.adapter"] as const;
export type Operation = (typeof OPERATIONS)[number];
export interface Ctx {
  traceId: string;
  spanId: string;
  flags: string;
}

const EXPORT_TIMEOUT_MS = 1500;
const SAFE_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:\-/]{0,63}$/;
const TP = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export function parseTraceparent(v: string | undefined): Ctx | null {
  const m = TP.exec((v ?? "").trim());
  if (!m || /^0+$/.test(m[1]!) || /^0+$/.test(m[2]!)) return null;
  return { traceId: m[1]!, spanId: m[2]!, flags: m[3]! };
}
export const formatTraceparent = (c: Ctx): string => `00-${c.traceId}-${c.spanId}-${c.flags}`;

// Fresh child span under `parent`; a new sampled root when there is no valid parent.
export function childOf(parent: Ctx | null): Ctx {
  return {
    traceId: parent?.traceId ?? randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
    flags: parent?.flags ?? "01",
  };
}

export function endpoint(e: Env): string | null {
  if (e.OTEL_SDK_DISABLED?.trim().toLowerCase() === "true") return null;
  const raw = e.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return raw.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export const safeModel = (m: string | undefined): string => (m && SAFE_MODEL.test(m) ? m : "unknown");
const nanos = (ms: number): string => (BigInt(Math.round(ms * 1000)) * 1000n).toString();
const resource = { attributes: [{ key: "service.name", value: { stringValue: "orch-skill" } }] };
const scope = { name: "orch-apm" };

async function post(url: string, body: unknown): Promise<void> {
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
    });
  } catch {
    /* outage never affects the task */
  }
}

// One span and one delta-histogram point for a finished operation. Never throws.
export async function recordOperation(
  e: Env,
  op: Operation,
  ctx: Ctx,
  parent: Ctx | null,
  startMs: number,
  endMs: number,
  outcome: Outcome,
  model?: string,
): Promise<void> {
  const base = endpoint(e);
  if (!base) return;
  const m = safeModel(model);
  const sample = { key: "operation", value: { stringValue: op } };
  const sampled = (parseInt(ctx.flags, 16) & 1) === 1;
  await Promise.all([
    sampled ? post(`${base}/v1/traces`, {
      resourceSpans: [
        {
          resource,
          scopeSpans: [
            {
              scope,
              spans: [
                {
                  traceId: ctx.traceId,
                  spanId: ctx.spanId,
                  ...(parent ? { parentSpanId: parent.spanId } : {}),
                  name: op,
                  kind: 1,
                  startTimeUnixNano: nanos(startMs),
                  endTimeUnixNano: nanos(endMs),
                  flags: parseInt(ctx.flags, 16),
                  status: { code: outcome === "ok" ? 1 : 2 },
                  attributes: [
                    sample,
                    { key: "outcome", value: { stringValue: outcome } },
                    { key: "model", value: { stringValue: m } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }) : Promise.resolve(),
    post(`${base}/v1/metrics`, {
      resourceMetrics: [
        {
          resource,
          scopeMetrics: [
            {
              scope,
              metrics: [
                {
                  name: "agent.operation.duration",
                  unit: "s",
                  histogram: {
                    aggregationTemporality: 1,
                    dataPoints: [
                      {
                        startTimeUnixNano: nanos(startMs),
                        timeUnixNano: nanos(endMs),
                        count: "1",
                        sum: Math.max(0, endMs - startMs) / 1000,
                        bucketCounts: ["1"],
                        explicitBounds: [],
                        attributes: [
                          sample,
                          { key: "outcome", value: { stringValue: outcome } },
                          { key: "model", value: { stringValue: m } },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    }),
  ]);
}

export function outcomeOf(rc: number): Outcome {
  return rc === 0
    ? "ok"
    : rc === 124
      ? "timeout"
      : rc === 130 || rc === 143
        ? "cancelled"
        : rc === 429
          ? "quota"
          : "error";
}

// ---- persisted run/node context (state.json `apm`), emitted after the run lock is released -------------
export interface Persisted {
  trace_id: string;
  span_id: string;
  parent_span_id: string | null;
  flags: string;
  start_ms: number;
  ended?: boolean;
}
export interface Pending {
  op: Operation;
  p: Persisted;
  endMs: number;
  outcome: Outcome;
  model?: string;
}
export const ctxOf = (p: Persisted): Ctx => ({ traceId: p.trace_id, spanId: p.span_id, flags: p.flags });
export function persistChild(parent: Ctx | null, parentSpan: string | null): Persisted {
  const c = childOf(parent);
  return {
    trace_id: c.traceId,
    span_id: c.spanId,
    parent_span_id: parent ? (parentSpan ?? parent.spanId) : null,
    flags: c.flags,
    start_ms: Date.now(),
  };
}
export async function flushPending(e: Env, list: Pending[]): Promise<void> {
  for (const x of list) {
    const parent = x.p.parent_span_id ? { traceId: x.p.trace_id, spanId: x.p.parent_span_id, flags: x.p.flags } : null;
    await recordOperation(e, x.op, ctxOf(x.p), parent, x.p.start_ms, x.endMs, x.outcome, x.model);
  }
}
// Existing quota/error classification (idle-autopilot QUOTA) applied to a node's status and error text.
export function nodeOutcome(status: string, error: string, quota: RegExp): Outcome {
  if (status === "done") return "ok";
  if (status === "stopped" || status === "skipped" || status === "covered") return "cancelled";
  if (/\btimed? ?out\b/i.test(error)) return "timeout";
  return quota.test(error) ? "quota" : "error";
}
