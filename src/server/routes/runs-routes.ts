import { dirname } from "node:path";
import { nodeFromFiles } from "../../../skills/orch/core/state/node-files";
import { dispatchPath } from "../dispatch-path";

import type { ApiError } from "../../shared/types/api-error";
import type { ChatEnvelope } from "../../shared/types/chat-envelope";
import type { JobLogEnvelope } from "../../shared/types/job-log-envelope";
import type { RunEnvelope } from "../../shared/types/run-envelope";
import type { RunMessagesEnvelope } from "../../shared/types/run-message";
import type { RunsEnvelope } from "../../shared/types/runs-envelope";
import { etagOf } from "../documents/document-store";
import type { RouteHandler } from "../http/route";
import { jsonResponse, notFound, notModified } from "../http/responses";
import { readJobLog, readJobSession } from "../runs/job-log-reader";
import { OwnerActivityReader, homeSpawner } from "../runs/owner-activity";
import { readEvents } from "../runs/run-events-reader";
import { readRunMessages } from "../runs/run-messages-reader";
import { parseVerifyOutput } from "../runs/verify-output";
import { coordinatorState } from "../runs/coordinator-state";
import { readRunCached, listRunsCached } from "../runs/runs-reader";
import { SessionChatReader } from "../runs/session-chat-reader";
import type { ServerContext } from "../types/server-context";

const IF_NONE_MATCH: string = "if-none-match";
const ETAG_HEADER: string = "ETag";
const CORRUPT_STATE: string = "state.json is not valid JSON";

// The ETag covers the payload only — never `generated_at` — so an unchanged runs/ tree yields a 304.
function payloadEtag(payload: unknown): string {
  return etagOf(new TextEncoder().encode(JSON.stringify(payload)));
}

export function listRunsHandler(ctx: ServerContext): RouteHandler {
  return (req: Request): Response => {
    const bypass = new URL(req.url).searchParams.get("cache") === "skip";
    const result = listRunsCached(ctx.paths, bypass);
    const runs = result.runs;
    const body: RunsEnvelope = { generated_at: new Date().toISOString(), runs, cache: result.cache };
    const etag = payloadEtag(runs);
    if (req.headers.get(IF_NONE_MATCH) === etag) {
      return notModified(etag);
    }
    return jsonResponse(200, body, { [ETAG_HEADER]: etag });
  };
}

type NodeDoc = Record<string, unknown>;

/** The run document without the per-node bulk (selection history, log tails): `GET /runs/{id}/nodes/{node}` serves them. */
export function slimRun<T extends { nodes?: unknown }>(run: T): T {
  const nodes = Array.isArray(run.nodes) ? (run.nodes as NodeDoc[]) : null;
  if (nodes === null) {
    return run;
  }
  const slim = nodes.map((node) => {
    const history = Array.isArray(node.selection_history) ? (node.selection_history as Array<{ seq?: number }>) : null;
    const attempts = Array.isArray(node.attempts) ? (node.attempts as NodeDoc[]) : null;
    const out: NodeDoc = { ...node, log_tail: [] };
    if (history !== null) {
      // The newest event stays: the graph card reads the effort from it.
      out.selection_history = history.length === 0 ? [] : [history.reduce((best, e) => ((e.seq ?? 0) >= (best.seq ?? 0) ? e : best))];
    }
    if (attempts !== null) {
      out.attempts = attempts.map((attempt) => (attempt.log_tail === undefined ? attempt : { ...attempt, log_tail: [] }));
    }
    return out;
  });
  return { ...run, nodes: slim };
}

/** `GET /api/runs/{id}/nodes/{node}`: one node with its full selection history, log tail and attempts. */
export function readRunNodeHandler(ctx: ServerContext): RouteHandler {
  return (_req: Request, params: Readonly<Record<string, string>>): Response => {
    const result = readRunCached(ctx.paths, params.id ?? "").result;
    if (result.kind !== "ok") {
      return notFound();
    }
    const slim = (result.run.nodes as unknown as NodeDoc[]).find((candidate) => candidate.id === params.node);
    if (slim === undefined) {
      return notFound();
    }
    // The run document holds the slim node; the files hold the full selection history, log tail and attempts.
    const node = nodeFromFiles(dirname(ctx.paths.runs), params.id ?? "", slim);
    return jsonResponse(200, { node });
  };
}

/** The run document the API serves: coordinator state added, per-node history slimmed. */
export function shapeRun<T extends { nodes?: unknown }>(ctx: ServerContext, run: T): T {
  const orchestrator = coordinatorState(ctx.paths.runs, run as unknown as Record<string, unknown>);
  return slimRun(orchestrator === null ? run : { ...run, orchestrator_state: orchestrator, coordinator_state: orchestrator });
}

/** The current run document for the live stream's diffs, or null when the run cannot be read. */
export function liveRunDocument(ctx: ServerContext, id: string): Record<string, unknown> | null {
  const result = readRunCached(ctx.paths, id).result;
  return result.kind === "ok" ? (shapeRun(ctx, result.run) as unknown as Record<string, unknown>) : null;
}

// `params.id` arrives percent-decoded from Bun; `readRun` rejects anything outside the id alphabet.
export function readRunHandler(ctx: ServerContext): RouteHandler {
  return (req: Request, params: Readonly<Record<string, string>>): Response => {
    const bypass = new URL(req.url).searchParams.get("cache") === "skip";
    const cached = readRunCached(ctx.paths, params.id ?? "", bypass);
    const result = cached.result;
    if (result.kind === "missing") {
      return notFound();
    }
    if (result.kind === "corrupt") {
      const error: ApiError = { error: CORRUPT_STATE };
      return jsonResponse(500, error);
    }
    const run = shapeRun(ctx, result.run);
    const etag = payloadEtag(run);
    if (req.headers.get(IF_NONE_MATCH) === etag) {
      return notModified(etag);
    }
    const body: RunEnvelope = { generated_at: new Date().toISOString(), run, cache: cached.cache };
    return jsonResponse(200, body, { [ETAG_HEADER]: etag });
  };
}

export interface DispatchResult {
  code: number;
  out: string;
  err: string;
}

// Runs dispatch.ts without blocking the event loop and resolves once the script exits.
async function spawnDispatch(ctx: ServerContext, args: readonly string[]): Promise<DispatchResult> {
  const proc = Bun.spawn([process.execPath, dispatchPath(), ...args], {
    env: { ...process.env, HARNESS_ORCH_HOME: ctx.paths.home },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdoutBytes, stderrBytes, exitCode] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).arrayBuffer(),
    proc.exited,
  ]);
  return { code: exitCode, out: new TextDecoder().decode(stdoutBytes).trim(), err: new TextDecoder().decode(stderrBytes).trim() };
}

/** HTTP status for a failed dispatch: exit 2 (usage, unknown run) is 400, a refusal (exit 1, "... refused") is 409, anything else 500. */
export function dispatchFailureStatus(result: DispatchResult): number {
  if (result.code === 2) return 400;
  if (result.code === 1 && /\brefused\b/.test(result.err || result.out)) return 409;
  return 500;
}

function dispatchFailure(result: DispatchResult): Response {
  const error: ApiError = { error: result.err || result.out || `dispatch exited ${result.code}` };
  return jsonResponse(dispatchFailureStatus(result), error);
}

async function dispatchSubcommand(ctx: ServerContext, args: readonly string[]): Promise<Response> {
  const result = await spawnDispatch(ctx, args);
  return result.code === 0 ? jsonResponse(200, { ok: true, output: result.out }) : dispatchFailure(result);
}

/** `run verify <id>`: the failures that keep the run from finishing. Exit 1 is a verdict, not an error. */
export async function verifyRun(ctx: ServerContext, runId: string): Promise<Response> {
  const result = await spawnDispatch(ctx, ["run", "verify", runId]);
  if (result.code === 0) {
    return jsonResponse(200, { ok: true, failures: [] });
  }
  if (result.code !== 1 || !result.out.startsWith("verify FAILED")) {
    return dispatchFailure(result);
  }
  return jsonResponse(200, { ok: false, failures: parseVerifyOutput(result.out) });
}

/** Finishes a run by hand: no verify, no closure gate, an optional reason (`run finish --force --no-gate --reason T`). */
export function finishRun(ctx: ServerContext, runId: string, reasonInput: string | undefined): Promise<Response> {
  const reason = (reasonInput ?? "").trim() || "marked done by hand";
  return dispatchSubcommand(ctx, ["run", "finish", runId, "--force", "--no-gate", "--reason", reason]);
}

/** Marks one node done by hand: `node update <run> <node> done --force --reason T`. */
export function markNodeDone(ctx: ServerContext, runId: string, nodeId: string, reason: string): Promise<Response> {
  return dispatchSubcommand(ctx, ["node", "update", runId, nodeId, "done", "--force", "--reason", reason.trim() || "marked done by hand"]);
}

/** Marks a done node reviewed: `node result <run> <node> --verdict full --summary T`. */
export function markNodeReviewed(ctx: ServerContext, runId: string, nodeId: string, reason: string): Promise<Response> {
  return dispatchSubcommand(ctx, ["node", "result", runId, nodeId, "--verdict", "full", "--summary", reason]);
}

function runVerbHandler(ctx: ServerContext, verb: string): RouteHandler {
  return (_req: Request, params: Readonly<Record<string, string>>): Promise<Response> | Response => {
    const id = params.id ?? "";
    if (id === "") {
      return jsonResponse(400, { error: "missing run id" });
    }
    return dispatchSubcommand(ctx, ["run", verb, id]);
  };
}

export function retryRunHandler(ctx: ServerContext): RouteHandler {
  return runVerbHandler(ctx, "retry");
}

export function stopRunHandler(ctx: ServerContext): RouteHandler {
  return runVerbHandler(ctx, "stop");
}

/** Pauses a run: `run pause <id>`. The run starts nothing new until it is resumed. */
export function pauseRunHandler(ctx: ServerContext): RouteHandler {
  return runVerbHandler(ctx, "pause");
}

/** Cancels one running node: `node cancel <id> <node>`. Other nodes and the run are not touched. */
export function cancelNodeHandler(ctx: ServerContext): RouteHandler {
  return (_req: Request, params: Readonly<Record<string, string>>): Promise<Response> | Response => {
    const runId = params.id ?? "";
    const nodeId = params.node ?? "";
    if (runId === "" || nodeId === "") {
      return jsonResponse(400, { error: "missing run or node id" });
    }
    return dispatchSubcommand(ctx, ["node", "cancel", runId, nodeId]);
  };
}

/** Ends a finished-but-alive node: `node reap <id> <node>` kills its job tree, keeps the result, sets it done. */
export function reapNodeHandler(ctx: ServerContext): RouteHandler {
  return (_req: Request, params: Readonly<Record<string, string>>): Promise<Response> | Response => {
    const runId = params.id ?? "";
    const nodeId = params.node ?? "";
    if (runId === "" || nodeId === "") {
      return jsonResponse(400, { error: "missing run or node id" });
    }
    return dispatchSubcommand(ctx, ["node", "reap", runId, nodeId]);
  };
}

/** Sets the run's own parallel cap: `run set <id> max_parallel <n|-1>`. The global cap still bounds it. */
export function setMaxParallelRun(ctx: ServerContext, runId: string, value: number): Promise<Response> {
  return dispatchSubcommand(ctx, ["run", "set", runId, "max_parallel", String(value)]);
}

/** Resumes a limit pause: `limits resume <id> --raise <value> | --ignore`. */
export function resumeLimitRun(ctx: ServerContext, runId: string, input: { mode: "raise" | "ignore"; value?: number }): Promise<Response> {
  if (input.mode === "raise" && input.value === undefined) {
    return Promise.resolve(jsonResponse(400, { error: "raise needs a value" }));
  }
  const how = input.mode === "raise" ? ["--raise", String(input.value)] : ["--ignore"];
  return dispatchSubcommand(ctx, ["limits", "resume", runId, ...how]);
}

/** The user picks the coordinator pane: `run repoint <id> <socket> <pane>` (the pane must be a candidate). */
export function repointRun(ctx: ServerContext, runId: string, input: { socket_path: string; pane_id: string }): Promise<Response> {
  return dispatchSubcommand(ctx, ["run", "repoint", runId, input.socket_path, input.pane_id]);
}

/** A user message for a node, as the controller validated it. */
export interface NodeMessageInput {
  text: string;
  ask?: string;
}

/** Sends a message to a node: `node tell <id> <node> <text> --from user`. Delivered by herdr pane or inbox. */
export function tellNode(ctx: ServerContext, runId: string, nodeId: string, input: NodeMessageInput): Promise<Response> {
  return dispatchSubcommand(ctx, ["node", "tell", runId, nodeId, input.text.trim(), "--from", "user"]);
}

/** Answers a node's open ask: `node answer <id> <node> <text> --from user [--ask <id>]`. */
export function answerNode(ctx: ServerContext, runId: string, nodeId: string, input: NodeMessageInput): Promise<Response> {
  const args = ["node", "answer", runId, nodeId, input.text.trim(), "--from", "user"];
  if (input.ask !== undefined && input.ask !== "") {
    args.push("--ask", input.ask);
  }
  return dispatchSubcommand(ctx, args);
}

/** Every message of a run, oldest first (tells, asks with their answers, answers). */
export function readRunMessagesHandler(ctx: ServerContext): RouteHandler {
  return (_req: Request, params: Readonly<Record<string, string>>): Response => {
    const body: RunMessagesEnvelope = { messages: readRunMessages(ctx.paths, params.id ?? "") };
    return jsonResponse(200, body);
  };
}

/** The user path that resumes a stopped run: `run resume <id> --stopped`. */
export function resumeRunHandler(ctx: ServerContext): RouteHandler {
  return (_req: Request, params: Readonly<Record<string, string>>): Promise<Response> | Response => {
    const id = params.id ?? "";
    if (id === "") {
      return jsonResponse(400, { error: "missing run id" });
    }
    return dispatchSubcommand(ctx, ["run", "resume", id, "--stopped"]);
  };
}

export function retryNodeHandler(ctx: ServerContext): RouteHandler {
  return (_req: Request, params: Readonly<Record<string, string>>): Promise<Response> | Response => {
    const runId = params.id ?? "";
    const nodeId = params.node ?? "";
    if (runId === "" || nodeId === "") {
      return jsonResponse(400, { error: "missing run or node id" });
    }
    return dispatchSubcommand(ctx, ["node", "retry", runId, nodeId]);
  };
}

/**
 * A node's whole transcript, so the dashboard can show the session rather than the tail.
 * Served per job id — the dashboard reads that off the node it is displaying.
 */
export function readJobLogHandler(ctx: ServerContext): RouteHandler {
  return (req: Request, params: Readonly<Record<string, string>>): Response => {
    const jobId = params.id ?? "";
    const result = readJobLog(ctx.paths, jobId);
    if (result.kind === "invalid" || result.kind === "missing") {
      return notFound();
    }
    const body: JobLogEnvelope = {
      job_id: jobId,
      session: readJobSession(ctx.paths, jobId),
      text: result.text,
      truncated: result.truncated,
      bytes: result.bytes,
    };
    const etag = payloadEtag(body);
    if (req.headers.get(IF_NONE_MATCH) === etag) {
      return notModified(etag);
    }
    return jsonResponse(200, body, { [ETAG_HEADER]: etag });
  };
}

/** Serves the job's conversation; 404 means no session or no transcript, so the dashboard uses the log. */
export function readJobChatHandler(
  ctx: ServerContext,
  reader: SessionChatReader = new SessionChatReader(),
): RouteHandler {
  return (req: Request, params: Readonly<Record<string, string>>): Response => {
    const jobId = params.id ?? "";
    const session = readJobSession(ctx.paths, jobId);
    if (session === null) {
      return notFound();
    }
    const result = reader.read(session);
    if (result.kind !== "ok") {
      return notFound();
    }
    const body: ChatEnvelope = {
      job_id: jobId,
      session,
      turns: result.turns,
      messages: result.messages,
      truncated: result.truncated,
    };
    const etag = payloadEtag(body);
    if (req.headers.get(IF_NONE_MATCH) === etag) {
      return notModified(etag);
    }
    return jsonResponse(200, body, { [ETAG_HEADER]: etag });
  };
}

/** The run's activity feed; `?after=N` returns only events past that cursor. */
export function readRunEventsHandler(ctx: ServerContext): RouteHandler {
  return (req: Request, params: Readonly<Record<string, string>>): Response => {
    const raw = new URL(req.url).searchParams.get("after") ?? "0";
    const after = /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
    const body = readEvents(ctx.paths, params.id ?? "", after);
    return body === null ? notFound() : jsonResponse(200, body);
  };
}

/**
 * The owner session's recent activity, reduced and bounded; 404 when the node has no checkable owner.
 * `?before=<seq>` returns one page of older history instead (cursor: the body's `older`).
 */
export function readNodeActivityHandler(ctx: ServerContext, reader: OwnerActivityReader = new OwnerActivityReader(homeSpawner(ctx.paths.home))): RouteHandler {
  return async (req: Request, params: Readonly<Record<string, string>>): Promise<Response> => {
    const search = new URL(req.url).searchParams;
    const before = search.get("before");
    if (before !== null && before !== "") {
      if (!/^\d{1,15}$/.test(before)) {
        return jsonResponse(400, { error: "before must be a message seq number" });
      }
      const page = await reader.readOlder(params.id ?? "", params.node ?? "", Number(before));
      return page.kind === "none" ? notFound() : jsonResponse(200, page.body);
    }
    const after = search.get("after");
    const result = await reader.read(params.id ?? "", params.node ?? "", after !== null && after !== "" ? after : null);
    return result.kind === "none" ? notFound() : jsonResponse(200, result.body);
  };
}
