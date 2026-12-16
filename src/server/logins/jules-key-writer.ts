import { randomUUID } from "node:crypto";

/** Writes the Jules API key to `harness-logins/jules` (mode 0600) on the logins PVC. The key travels in a short-lived Secret, never in a Job spec, log or response. */
export interface KubectlRunner {
  run(args: readonly string[], stdin?: string): Promise<{ code: number; out: string }>;
}

export function validJulesKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length < 8 || trimmed.length > 512 || /\s/.test(trimmed)) throw new Error("invalid Jules API key");
  return trimmed;
}

export function julesKeyManifests(id: string, key: string, namespace: string, claim: string, image: string): { secret: object; job: object } {
  const labels = { "app.kubernetes.io/name": "orch-jules-key" };
  return {
    secret: { apiVersion: "v1", kind: "Secret", metadata: { name: id, namespace, labels }, type: "Opaque", stringData: { key } },
    job: {
      apiVersion: "batch/v1",
      kind: "Job",
      metadata: { name: id, namespace, labels },
      spec: {
        backoffLimit: 0,
        activeDeadlineSeconds: 120,
        ttlSecondsAfterFinished: 30,
        template: {
          metadata: { labels },
          spec: {
            restartPolicy: "Never",
            automountServiceAccountToken: false,
            containers: [{
              name: "write",
              image,
              command: ["/bin/sh", "-c", "umask 077 && cp /in/key /logins/jules.tmp && chmod 600 /logins/jules.tmp && mv /logins/jules.tmp /logins/jules"],
              volumeMounts: [{ name: "key", mountPath: "/in", readOnly: true }, { name: "logins", mountPath: "/logins" }],
            }],
            volumes: [{ name: "key", secret: { secretName: id } }, { name: "logins", persistentVolumeClaim: { claimName: claim } }],
          },
        },
      },
    },
  };
}

export class JulesKeyWriter {
  constructor(
    private readonly kubectl: KubectlRunner,
    private readonly namespace: string = process.env["ORCH_LOGIN_NAMESPACE"] ?? "agent-system",
    private readonly claim: string = process.env["ORCH_HARNESS_LOGINS_CLAIM"] ?? "harness-logins",
    private readonly image: string = process.env["ORCH_WORKER_IMAGE"] ?? "ghcr.io/barnuri/agent-sandbox-worker:latest",
  ) {}

  async save(key: string): Promise<void> {
    const id = `orch-jules-key-${randomUUID().slice(0, 8)}`;
    const { secret, job } = julesKeyManifests(id, validJulesKey(key), this.namespace, this.claim, this.image);
    try {
      const applied = await this.kubectl.run(["apply", "-f", "-"], JSON.stringify({ apiVersion: "v1", kind: "List", items: [secret, job] }));
      if (applied.code !== 0) throw new Error("could not start the key Job");
      const done = await this.kubectl.run(["wait", "-n", this.namespace, "--for=condition=complete", `job/${id}`, "--timeout=90s"]);
      if (done.code !== 0) throw new Error("the key Job did not complete");
    } finally {
      await this.kubectl.run(["delete", "-n", this.namespace, `job/${id}`, `secret/${id}`, "--ignore-not-found", "--wait=false"]);
    }
  }
}

export const bunKubectl: KubectlRunner = {
  async run(args, stdin) {
    const proc = Bun.spawn([process.env["KUBECTL"] ?? "kubectl", ...args], { stdin: stdin === undefined ? "ignore" : new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
    const out = await new Response(proc.stdout).text();
    return { code: await proc.exited, out };
  },
};
