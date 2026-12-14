import type { SecretsDirectory } from "./secrets-directory";

export const SECRET_NAME = "llm-hub-provider-keys";
export const HUB_DEPLOYMENT = "agent-sandbox-llm-hub";
const NAMESPACE = "agent-system";
const CONTEXT = "minikube";

export interface CommandResult {
  readonly code: number;
  readonly stderr: string;
}

/** Runs one command with no shell. The arguments never hold a key. */
export type CommandRunner = (argv: readonly string[]) => Promise<CommandResult>;

export async function spawnCommand(argv: readonly string[]): Promise<CommandResult> {
  try {
    const proc = Bun.spawn([...argv], { stdout: "ignore", stderr: "pipe", stdin: "ignore", timeout: 180_000 });
    const stderr = await new Response(proc.stderr).text();
    return { code: await proc.exited, stderr: stderr.trim() };
  } catch {
    return { code: 127, stderr: `${argv[0] ?? "command"} is not installed or not on PATH` };
  }
}

export class ClusterStepError extends Error {}

/**
 * Puts keys into the in-cluster Secret and restarts only the llm-hub. The key goes to kubectl in a
 * mode-600 patch file, never in an argument, so it is not in the process list. Only the minikube
 * context is used.
 */
export class ClusterKeys {
  constructor(private readonly secrets: SecretsDirectory, private readonly run: CommandRunner = spawnCommand) {}

  /** Merges `values` (file name to plain value) into the Secret. A null value deletes that key. Other keys of the Secret stay. */
  async store(values: Readonly<Record<string, string | null>>): Promise<void> {
    const data = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value === null ? null : Buffer.from(value, "utf8").toString("base64")]));
    const result = await this.secrets.withTempFile(JSON.stringify({ data }), (file) =>
      this.run(["kubectl", "--context", CONTEXT, "-n", NAMESPACE, "patch", "secret", SECRET_NAME, "--type", "merge", "--patch-file", file]),
    );
    if (result.code !== 0) throw new ClusterStepError(`updating the Secret ${SECRET_NAME} failed: ${firstLine(result.stderr)}`);
  }

  /**
   * Starts a rolling restart of the llm-hub Deployment and returns at once. A caller that waits for the new pod
   * would outlive the 15 s limit of the host proxy, so the page polls the state instead.
   */
  async restartHub(): Promise<void> {
    const restart = await this.run(["kubectl", "--context", CONTEXT, "-n", NAMESPACE, "rollout", "restart", `deployment/${HUB_DEPLOYMENT}`]);
    if (restart.code !== 0) throw new ClusterStepError(`restarting ${HUB_DEPLOYMENT} failed: ${firstLine(restart.stderr)}`);
  }
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.slice(0, 200) || "no error text";
}
