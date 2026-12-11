import { dispatchPath } from "../dispatch-path";
import { listLessons } from "../../../skills/orch/core/lessons";
import type { ServerContext } from "../types/server-context";
import { jsonResponse } from "../http/responses";

interface DispatchResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function dispatch(home: string, args: string[]): Promise<DispatchResult> {
  const child = Bun.spawn([process.execPath, dispatchPath(), ...args], {
    env: { ...process.env, HARNESS_ORCH_HOME: home },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout: stdout.trim(), stderr: stderr.trim() };
}

function dispatchResponse(result: DispatchResult): Response {
  if (result.code !== 0) {
    return jsonResponse(result.code === 2 ? 400 : 500, {
      error: result.stderr || result.stdout || `dispatch exited ${result.code}`,
    });
  }
  try {
    return jsonResponse(200, JSON.parse(result.stdout || "null"));
  } catch {
    return jsonResponse(200, { ok: true, output: result.stdout });
  }
}

export async function revertOutcome(ctx: ServerContext, id: string): Promise<Response> {
  const result = await dispatch(ctx.paths.home, ["memory", "revert", id]);
  if (result.code !== 0 && result.stderr.includes("unknown id")) {
    return jsonResponse(404, { error: result.stderr });
  }
  return dispatchResponse(result);
}

export async function recordOutcome(
  ctx: ServerContext,
  input: {
    profile: string;
    outcome: string;
    task_kind?: string;
    note?: string;
    model_id?: string;
    source?: string;
    evidence?: Record<string, unknown>;
  },
): Promise<Response> {
  const args = [
    "memory",
    "add",
    "--profile",
    input.profile,
    "--outcome",
    input.outcome,
    "--kind",
    input.task_kind ?? "",
    "--note",
    input.note ?? "",
    "--source",
    input.source ?? "external",
  ];
  if (input.model_id) args.push("--model-id", input.model_id);
  if (input.evidence) args.push("--evidence", JSON.stringify(input.evidence));
  return dispatchResponse(await dispatch(ctx.paths.home, args));
}

export async function listRepoLessons(ctx: ServerContext, repo: string): Promise<Response> {
  return jsonResponse(200, await listLessons(ctx.paths.home, repo));
}

export async function createLesson(
  ctx: ServerContext,
  input: { repo: string; text: string; evidence: Array<{ type: string; id: string; detail: string }>; apply: boolean },
): Promise<Response> {
  const args = [
    "lessons",
    "add",
    "--repo",
    input.repo,
    "--text",
    input.text,
    "--evidence",
    JSON.stringify(input.evidence),
  ];
  if (!input.apply) args.push("--pending");
  return dispatchResponse(await dispatch(ctx.paths.home, args));
}

export async function changeLesson(ctx: ServerContext, id: string, action: "apply" | "revert"): Promise<Response> {
  const result = await dispatch(ctx.paths.home, ["lessons", action, id]);
  if (result.code !== 0 && result.stderr.includes("unknown id")) {
    return jsonResponse(404, { error: result.stderr });
  }
  return dispatchResponse(result);
}
