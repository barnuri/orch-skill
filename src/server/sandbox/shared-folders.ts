import os from "node:os";
import path from "node:path";

export interface CliResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type CliRunner = (args: readonly string[]) => Promise<CliResult>;

/** Where the agent-sandbox checkout lives: the stable clone the installer keeps, which also holds this host's deploy/shared-folders.local.json. `ORCH_SHARED_FOLDERS_CLI` names the script itself. */
export function cliScript(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const explicit = env.ORCH_SHARED_FOLDERS_CLI?.trim();
  if (explicit) return explicit;
  const dir = env.AGENT_SANDBOX_DIR?.trim() || path.join(os.homedir(), ".agent-sandbox", "repo");
  return path.join(dir, "scripts", "shared-folders.ts");
}

export const bunCliRunner: CliRunner = async (args) => {
  const proc = Bun.spawn([process.execPath, cliScript(), ...args], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { exitCode, stdout, stderr };
};

export type SharedFoldersReply = { readonly status: number; readonly body: unknown };

function parse(result: CliResult): unknown {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
}

/**
 * Lists, validates, adds and removes shared folders by running the agent-sandbox CLI on this host,
 * because the checks (symlinks, allowed roots, deny list) need the host file system. Exit 1 is a
 * rejection with reasons (HTTP 422), exit 2 or no JSON is a failure of the CLI itself (HTTP 502).
 */
export class SharedFoldersService {
  constructor(private readonly run: CliRunner = bunCliRunner) {}

  async list(): Promise<SharedFoldersReply> {
    return this.call(["list"]);
  }

  async validate(entry: unknown): Promise<SharedFoldersReply> {
    return this.call(["validate", "--json", JSON.stringify(entry)]);
  }

  async add(entry: unknown): Promise<SharedFoldersReply> {
    return this.call(["add", "--json", JSON.stringify(entry)]);
  }

  async remove(name: string): Promise<SharedFoldersReply> {
    return this.call(["remove", "--name", name]);
  }

  private async call(args: readonly string[]): Promise<SharedFoldersReply> {
    let result: CliResult;
    try {
      result = await this.run(args);
    } catch (error: unknown) {
      return { status: 502, body: { error: `shared folders CLI did not start: ${error instanceof Error ? error.message : "unknown error"}` } };
    }
    const body = parse(result);
    if (result.exitCode === 0 && body !== undefined) return { status: 200, body };
    if (result.exitCode === 1 && body !== undefined) return { status: 422, body };
    const detail = result.stderr.trim().split("\n").at(-1) ?? "";
    return { status: 502, body: { error: `shared folders CLI failed${detail === "" ? "" : `: ${detail}`}` } };
  }
}
