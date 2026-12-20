import { describe, expect, test } from "bun:test";
import type { StackPlan } from "../../../shared/dto/sandbox-update";
import { readRunningRefs, reconcilePlan, shaOfRef } from "./running-images";

const commit = (sha: string, date: string) => ({ sha, subject: "s", author: "a", date, url: "u" });
const plan: StackPlan = {
  checkedAt: "2026-12-15T00:00:00Z",
  toBuild: ["orch", "dispatcher"],
  runningTasks: [],
  rows: [
    { id: "orch", label: "orch", repo: "r", runningRef: "ghcr.io/barnuri/orch-skill:sha-182d0ba7a1f6", runningSha: "182d0ba7a1f6", masterSha: "2b9942e90d264f52", state: "behind", missing: [commit("2b9942e90d26", "2026-12-15T00:00:00Z"), commit("aaaaaaa1111", "2026-12-14T00:00:00Z")], missingTotal: 11, note: null },
    { id: "dispatcher", label: "dispatcher", repo: "r", runningRef: "ghcr.io/b/d:sha-eb3df3f3c161", runningSha: "eb3df3f3c161", masterSha: "d70b399a3d2e", state: "behind", missing: [], missingTotal: 9, note: null },
  ],
};
const deployments = { items: [{ metadata: { name: "agent-sandbox-dispatcher" }, spec: { template: { spec: { containers: [
  { name: "dispatcher", image: "ghcr.io/b/d:sha-par06724cc", env: [{ name: "WORKER_IMAGE", value: "ghcr.io/b/w:sha-6766f24" }] },
  { name: "orch", image: "ghcr.io/barnuri/orch-skill:sha-par2b9942e" },
] } } } }] };

describe("running images", () => {
  test("reads the image each component runs, with the worker image from the env", () => {
    expect(readRunningRefs(deployments)).toEqual({ dispatcher: "ghcr.io/b/d:sha-par06724cc", worker: "ghcr.io/b/w:sha-6766f24", orch: "ghcr.io/barnuri/orch-skill:sha-par2b9942e" });
  });
  test("a tag with par and a plain sha both give the commit", () => {
    expect(shaOfRef("x/y:sha-par2b9942e")).toBe("2b9942e");
    expect(shaOfRef("x/y:sha-6766f24")).toBe("6766f24");
    expect(shaOfRef("x/y:latest")).toBeNull();
  });
  test("an image set with kubectl replaces the helm value and names the drift, never behind and current together", () => {
    const result = reconcilePlan(plan, readRunningRefs(deployments));
    const orch = result.rows[0]!;
    expect(orch.state).toBe("current");
    expect(orch.missingTotal).toBe(0);
    expect(orch.note).toBe("Running sha-par2b9942e, helm says sha-182d0ba7a1f6. An update sets helm to the new image.");
    const dispatcher = result.rows[1]!;
    expect(dispatcher.runningSha).toBe("06724cc");
    expect(dispatcher.state).toBe("behind");
    expect(result.toBuild).toEqual(["dispatcher"]);
    expect(result.drift).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "image", action: expect.stringContaining("approved update") })]));
  });
  test("a running image that matches helm keeps the row as it is", () => {
    const same = { orch: "ghcr.io/barnuri/orch-skill:sha-182d0ba7a1f6" };
    expect(reconcilePlan(plan, same).rows[0]).toEqual(plan.rows[0]!);
  });
});
