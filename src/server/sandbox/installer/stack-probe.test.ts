import { describe, expect, test } from "bun:test";

import { probeStack, stackPlan, type StackCommandRunner } from "./stack-probe";

const HELM = JSON.stringify({ name: "agent-sandbox", version: 34, info: { status: "deployed" }, chart: { metadata: { name: "agent-sandbox", version: "0.1.0" } } });
const NODES = JSON.stringify({ items: [{ metadata: { name: "minikube" }, status: { conditions: [{ type: "Ready", status: "True" }] } }] });
function deploy(name: string, image: string, ready: number, replicas = 1) {
  return { metadata: { name }, spec: { replicas, template: { spec: { containers: [{ image }] } } }, status: { readyReplicas: ready } };
}
const DEPLOYS = JSON.stringify({ items: [deploy("agent-sandbox-dispatcher", "ghcr.io/barnuri/agent-sandbox-dispatcher:abc1234", 1), deploy("agent-sandbox-llm-hub", "ghcr.io/barnuri/llm-hub:v9", 1)] });

function runner(outputs: Record<string, string | Error>): StackCommandRunner {
  return async (argv) => {
    const key = argv.slice(0, 2).join(" ");
    const out = outputs[key];
    if (out === undefined || out instanceof Error) throw out ?? new Error(`no output for ${key}`);
    return out;
  };
}

describe("probeStack", () => {
  test("reads the real helm release, images and cluster as present", async () => {
    const rows = await probeStack(runner({ "helm status": HELM, "kubectl get": NODES }), "agent-sandbox", "agent-system", async () => DEPLOYS);
    expect(rows.map((row) => [row.name, row.status])).toEqual([
      ["Cluster", "present"],
      ["Helm release agent-sandbox", "present"],
      ["agent-sandbox-dispatcher", "present"],
      ["agent-sandbox-llm-hub", "present"],
    ]);
    expect(rows[1]?.detail).toContain("deployed");
    expect(rows[1]?.detail).toContain("revision 34");
    expect(rows[2]?.detail).toContain("abc1234");
    expect(rows[2]?.detail).toContain("1/1 ready");
  });

  test("a release that is not deployed is outdated and a deployment with no ready pod is outdated", async () => {
    const failed = JSON.stringify({ ...JSON.parse(HELM), info: { status: "failed" } });
    const none = JSON.stringify({ items: [deploy("agent-sandbox-dispatcher", "img:t", 0)] });
    const rows = await probeStack(runner({ "helm status": failed, "kubectl get": NODES }), "agent-sandbox", "agent-system", async () => none);
    expect(rows[1]?.status).toBe("outdated");
    expect(rows[2]?.status).toBe("outdated");
  });

  test("returns null rows when the cluster cannot be read", async () => {
    expect(await probeStack(runner({}), "agent-sandbox", "agent-system", async () => "{}")).toEqual([]);
  });
});

describe("stackPlan", () => {
  test("all present rows give an up to date plan", () => {
    const plan = stackPlan([{ name: "Cluster", status: "present", detail: "ok", action: "none" }]);
    expect(plan.upToDate).toBe(true);
    expect(plan.nextStep).toBe("Nothing to install.");
  });
});
