import { afterEach, expect, test } from "bun:test";
import { setK8sJobSpawner } from "../../core/adapters/spawn-k8s.ts";
import { setSpawnNode, spawnNode, workerRuntime } from "../../core/adapters/spawn-node.ts";
import type { SpawnJob } from "../../core/adapters/types.ts";

const originalRuntime = process.env.ORCH_WORKER_RUNTIME;

function job(env: Record<string, string> = {}): SpawnJob {
  return {
    home: "/orch/home",
    runId: "run-1",
    nodeId: "node-1",
    target: { kind: "profile", name: "opencode-hub" },
    prompt: "Implement the task",
    args: ["--role", "implementation"],
    env,
    repo: "/work/repo",
    resumeSession: "session-1",
  };
}

afterEach(() => {
  setK8sJobSpawner(undefined);
  if (originalRuntime === undefined) {
    delete process.env.ORCH_WORKER_RUNTIME;
  } else {
    process.env.ORCH_WORKER_RUNTIME = originalRuntime;
  }
});

test("local is the default worker runtime", async () => {
  let selected: SpawnJob | undefined;
  setSpawnNode(async (value) => {
    selected = value;
    return { jobId: "local-job" };
  });
  delete process.env.ORCH_WORKER_RUNTIME;

  expect(workerRuntime()).toBe("local");
  expect(await spawnNode(job())).toEqual({ jobId: "local-job" });
  expect(selected).toEqual(job());
});

test("k8s-job sends the complete job to the external spawner", async () => {
  let selected: SpawnJob | undefined;
  setK8sJobSpawner(async (value) => {
    selected = value;
    return { jobId: "k8s-job-1" };
  });
  process.env.ORCH_WORKER_RUNTIME = "k8s-job";
  const input = job();

  expect(workerRuntime()).toBe("k8s-job");
  expect(await spawnNode(input)).toEqual({ jobId: "k8s-job-1" });
  expect(selected).toBe(input);
});

test("a job can override the process worker runtime", async () => {
  let localCalls = 0;
  setSpawnNode(async () => {
    localCalls += 1;
    return { jobId: "local-job" };
  });
  process.env.ORCH_WORKER_RUNTIME = "k8s-job";

  expect(await spawnNode(job({ ORCH_WORKER_RUNTIME: "local" }))).toEqual({ jobId: "local-job" });
  expect(localCalls).toBe(1);
});

test("k8s-job fails clearly when the external spawner is not configured", async () => {
  await expect(spawnNode(job({ ORCH_WORKER_RUNTIME: "k8s-job" }))).rejects.toThrow("external spawner hook");
});

test("an unknown worker runtime fails before spawning", async () => {
  expect(() => workerRuntime({ ORCH_WORKER_RUNTIME: "container" })).toThrow("expected local or k8s-job");
});
