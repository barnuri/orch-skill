import type { SpawnJob, SpawnNode, SpawnResult } from "./types.ts";

export type K8sJobSpawner = SpawnNode;

let spawner: K8sJobSpawner | undefined;

export function setK8sJobSpawner(next: K8sJobSpawner | undefined): void {
  spawner = next;
}

export async function spawnK8sJob(job: SpawnJob): Promise<SpawnResult> {
  if (!spawner) {
    throw Object.assign(new Error("worker runtime k8s-job requires an external spawner hook"), { code: 2 });
  }
  return spawner(job);
}
