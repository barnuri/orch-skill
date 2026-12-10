import { createHash } from "node:crypto";
import { join } from "node:path";
import { loadEnv } from "./adapters/spawn.ts";
import { readCatalog } from "./adapters/routing.ts";
import { paths } from "./state/home.ts";
import { loadRun } from "./state/store.ts";

const REPORT_TIMEOUT_MS = 1000;
const TRACE_INPUT = /^[A-Za-z0-9._:-]+$/;

export interface OutcomeReport {
  source: "hub" | "native";
  harness: string | null;
  provider: string | null;
  model: string;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  duration_ms: number;
  outcome: "pass" | "fail";
  trace_id: string;
  data_policy: string | null;
  task_id: string;
}

function metadata(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed.slice(0, 128);
}

function nonNegativeNumber(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function milliseconds(start: unknown, end: unknown): number {
  if (typeof start !== "string" || typeof end !== "string") {
    return 0;
  }
  const duration = Date.parse(end) - Date.parse(start);
  return Number.isFinite(duration) && duration > 0 ? Math.floor(duration) : 0;
}

export function outcomeTraceId(runId: string, nodeId: string, harness: string, attempt: number): string {
  const raw = `${runId}:${nodeId}:${harness}:${attempt}`;
  return createHash("sha256").update(raw).digest("hex").slice(0, 32);
}

function taskId(runId: string, nodeId: string): string {
  const safe = `${runId}.${nodeId}`.replace(/[^A-Za-z0-9._/-]/g, "-");
  return safe.slice(0, 128).replace(/^[-.]+|[-.]+$/g, "") || "orch-node";
}

export async function buildOutcomeReport(
  home: string,
  runId: string,
  nodeId: string,
): Promise<OutcomeReport | null> {
  const [run, catalog] = await Promise.all([
    loadRun(home, runId),
    readCatalog(paths.profiles(home)).catch(() => null),
  ]);
  const node = run?.nodes.find((candidate) => candidate.id === nodeId);
  const profile = node?.profile ? catalog?.profiles?.[node.profile] : null;
  const result = node?.result;
  if (!run || !node || !profile || !result || !["full", "partial", "blocked"].includes(result.verdict)) {
    return null;
  }

  const harness = metadata(profile.harness) ?? metadata(node.adapter);
  const model = metadata(node.report?.model ?? node.actual_model ?? node.model ?? profile.model);
  if (!harness || !model || profile.route !== "hub" && profile.route !== "native") {
    return null;
  }

  const source = profile.route === "hub" ? "hub" : "native";
  const provider = source === "hub" ? metadata(node.hub?.actual?.provider ?? profile.provider) : metadata(profile.source);
  if (source === "native" && !provider) {
    return null;
  }
  const attempt = Math.max(1, Number(node.attempt_count ?? node.attempts?.length ?? 0) + 1);
  const traceId = metadata(run.trace_id ?? node.trace_id);
  const traceSeed = traceId && TRACE_INPUT.test(traceId) ? traceId : `${runId}:${nodeId}`;
  const report = node.report ?? {};
  const native = source === "native";

  return {
    source,
    harness,
    provider,
    model,
    tokens_in: native ? Math.floor(nonNegativeNumber(report.input_tokens)) : 0,
    tokens_out: native ? Math.floor(nonNegativeNumber(report.output_tokens)) : 0,
    cost_usd: native ? nonNegativeNumber(report.usd) : 0,
    duration_ms: milliseconds(node.started_at ?? node.started, node.finished_at ?? node.finished),
    outcome: result.verdict === "full" ? "pass" : "fail",
    trace_id: createHash("sha256").update(`${traceSeed}:${harness}:${attempt}`).digest("hex").slice(0, 32),
    data_policy: metadata(run.data_policy ?? node.data_policy ?? profile.data_policy),
    task_id: taskId(runId, nodeId),
  };
}

async function postOutcome(home: string, report: OutcomeReport): Promise<void> {
  const env = await loadEnv(home);
  if (!env.LLM_HUB_URL) {
    return;
  }
  const base = env.LLM_HUB_URL.replace(/\/+$/, "").replace(/\/v1$/, "");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (env.LLM_HUB_KEY) {
    headers.Authorization = `Bearer ${env.LLM_HUB_KEY}`;
  }
  await fetch(`${base}/api/outcomes`, {
    method: "POST",
    headers,
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
  });
}

export function reportNodeOutcome(home: string, runId: string, nodeId: string): void {
  void buildOutcomeReport(home, runId, nodeId)
    .then((report) => report ? postOutcome(home, report) : undefined)
    .catch(() => undefined);
}
