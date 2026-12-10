import type { LoginJobRuntime, LoginJobSpec } from "./login-runtime";

interface KubectlProcess {
  readonly exited: Promise<number>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
}

const JOB_LABEL: string = "app.kubernetes.io/name=orch-login";

export class KubectlLoginRuntime implements LoginJobRuntime {
  constructor(private readonly kubectl: string = process.env["KUBECTL"] ?? "kubectl") {}

  async create(spec: LoginJobSpec): Promise<void> {
    const proc = this.spawn(["apply", "-f", "-"], JSON.stringify(this.manifest(spec)));
    await this.expectSuccess(proc, `create login Job ${spec.id}`);
  }

  async *logs(id: string, namespace: string, signal: AbortSignal): AsyncIterable<string> {
    const proc = Bun.spawn([
      this.kubectl, "logs", "-n", namespace, `job/${id}`, "--follow=true", "--timestamps=false",
    ], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    signal.addEventListener("abort", () => proc.kill(), { once: true });
    const decoder = new TextDecoder();
    let pending: string = "";
    for await (const chunk of proc.stdout) {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        yield `${line}\n`;
      }
    }
    pending += decoder.decode();
    if (pending !== "") {
      yield pending;
    }
    if (!signal.aborted && await proc.exited !== 0) {
      throw new Error(await this.stderr(proc));
    }
  }

  async wait(id: string, namespace: string, signal: AbortSignal): Promise<"success" | "failed"> {
    const proc = Bun.spawn([
      this.kubectl, "wait", "-n", namespace, "--for=condition=complete", `job/${id}`, "--timeout=-1s",
    ], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
    signal.addEventListener("abort", () => proc.kill(), { once: true });
    return await proc.exited === 0 ? "success" : "failed";
  }

  async stop(id: string, namespace: string): Promise<void> {
    const proc = this.spawn([
      "delete", "job", id, "-n", namespace,
      "--ignore-not-found=true", "--wait=false", "--propagation-policy=Background",
    ]);
    await this.expectSuccess(proc, `delete login Job ${id}`);
  }

  private manifest(spec: LoginJobSpec): Record<string, unknown> {
    return {
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: {
        name: spec.id,
        namespace: spec.namespace,
        labels: { "app.kubernetes.io/name": JOB_LABEL.split("=")[1] },
      },
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds: spec.timeoutSeconds,
        ttlSecondsAfterFinished: 60,
        template: {
          metadata: { labels: { "app.kubernetes.io/name": JOB_LABEL.split("=")[1] } },
          spec: {
            restartPolicy: "Never",
            automountServiceAccountToken: false,
            containers: [{
              name: "login",
              image: spec.image,
              command: ["/bin/sh", "-lc", spec.command],
              volumeMounts: [{
                name: "harness-logins",
                mountPath: spec.configPath,
                subPath: spec.harness,
                readOnly: false,
              }],
            }],
            volumes: [{
              name: "harness-logins",
              persistentVolumeClaim: { claimName: spec.loginsClaim },
            }],
          },
        },
      },
    };
  }

  private spawn(args: readonly string[], stdin?: string): KubectlProcess {
    return Bun.spawn([this.kubectl, ...args], {
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  private async expectSuccess(proc: KubectlProcess, action: string): Promise<void> {
    if (await proc.exited === 0) {
      return;
    }
    throw new Error(`${action} failed: ${await this.stderr(proc)}`);
  }

  private async stderr(proc: KubectlProcess): Promise<string> {
    return (await new Response(proc.stderr).text()).trim() || "kubectl exited with an error";
  }
}
