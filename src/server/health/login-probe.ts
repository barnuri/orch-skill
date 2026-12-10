import type { HarnessLoginState } from "../../shared/types/health";

/** Result of one harness status command: exit code and combined output. */
export interface LoginCommandResult {
  code: number;
  output: string;
}

export interface LoginProbeResult {
  login: HarnessLoginState;
  message: string;
}

/** Runs a status command for a resolved binary. Injected so tests never start a real CLI. */
export type LoginCommandRunner = (binary: string, args: string[]) => Promise<LoginCommandResult>;

const PROBE_TIMEOUT_MS = 10_000;

export const LOGIN_PROBE_MESSAGE = {
  unknown: "login state could not be read",
  copilotUnverified: "no non-interactive login status command is verified for copilot",
} as const;

async function runCommand(binary: string, args: string[]): Promise<LoginCommandResult> {
  const proc = Bun.spawn([binary, ...args], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: PROBE_TIMEOUT_MS,
    killSignal: "SIGKILL",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, output: `${out}\n${err}` };
}

/**
 * Per-harness login probes. Each reads the CLI's own non-interactive status command, verified on this machine:
 * - claude: `auth status` prints JSON with `loggedIn`; exit 1 when logged out.
 * - codex: `login status` exits 0 when logged in.
 * - cursor-agent: `status` exits 0 and prints "Logged in" when logged in.
 * - opencode: `auth list` prints one row per stored credential or env var; no rows means logged out.
 * - copilot: no verified status command, so the state stays unknown.
 */
export async function probeHarnessLogin(harness: string, binary: string, run: LoginCommandRunner = runCommand): Promise<LoginProbeResult> {
  try {
    if (harness === "claude") {
      const r = await run(binary, ["auth", "status"]);
      const parsed = parseJsonObject(r.output);
      if (parsed === null) return unknown("claude auth status printed no JSON");
      return parsed.loggedIn === true ? loggedIn("claude") : loggedOut("claude is not logged in");
    }
    if (harness === "codex") {
      const r = await run(binary, ["login", "status"]);
      return r.code === 0 ? loggedIn(r.output.trim()) : loggedOut(r.output.trim() || "codex is not logged in");
    }
    if (harness === "cursor-agent") {
      const r = await run(binary, ["status"]);
      if (r.code !== 0) return loggedOut(r.output.trim() || "cursor-agent is not logged in");
      return /logged in/i.test(r.output) ? loggedIn("cursor-agent") : loggedOut("cursor-agent is not logged in");
    }
    if (harness === "opencode") {
      const r = await run(binary, ["auth", "list"]);
      if (r.code !== 0) return unknown("opencode auth list failed");
      const rows = r.output.split("\n").filter((line) => line.trim() !== "");
      return rows.length > 0 ? loggedIn("opencode") : loggedOut("opencode has no stored credentials");
    }
    if (harness === "copilot") {
      return unknown(LOGIN_PROBE_MESSAGE.copilotUnverified);
    }
    return unknown(LOGIN_PROBE_MESSAGE.unknown);
  } catch {
    return unknown(LOGIN_PROBE_MESSAGE.unknown);
  }
}

function loggedIn(message: string): LoginProbeResult {
  return { login: "logged_in", message };
}

function loggedOut(message: string): LoginProbeResult {
  return { login: "logged_out", message };
}

function unknown(message: string): LoginProbeResult {
  return { login: "unknown", message };
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text.trim());
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
