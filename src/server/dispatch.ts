import { dispatchPath } from "./dispatch-path";
import type { ServerContext } from "./types/server-context";

export interface DispatchResult {
  code: number;
  out: string;
  err: string;
}

export async function spawnDispatch(ctx: ServerContext, args: readonly string[]): Promise<DispatchResult> {
  const proc = Bun.spawn([process.execPath, dispatchPath(), ...args], {
    env: { ...process.env, HARNESS_ORCH_HOME: ctx.paths.home },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdoutBytes, stderrBytes, code] = await Promise.all([
    new Response(proc.stdout).arrayBuffer(),
    new Response(proc.stderr).arrayBuffer(),
    proc.exited,
  ]);
  return {
    code,
    out: new TextDecoder().decode(stdoutBytes).trim(),
    err: new TextDecoder().decode(stderrBytes).trim(),
  };
}

export function dispatchFailureStatus(result: DispatchResult): number {
  if (result.code === 2) {
    return 400;
  }
  if (result.code === 1 && /\brefused\b/.test(result.err || result.out)) {
    return 409;
  }
  return 500;
}
