import { describe, expect, test } from "bun:test";

import type { BuildInfo } from "../../../shared/types/build-info";
import { build } from "../../test/build-fixture";
import type { ApiResult } from "../../api/result";
import { busyWarning, confirmBody, hostStatus, needsAttention, restartNeeded, sandboxUpdateBlock } from "./updates-logic";

const ok = (b: BuildInfo): ApiResult<BuildInfo> => ({ kind: "ok", body: b, etag: null });

describe("hostStatus", () => {
  test("up to date", () => expect(hostStatus(ok(build())).state).toBe("current"));
  test("behind", () => expect(hostStatus(ok(build({}, { behind: 3 }))).state).toBe("behind"));
  test("a failed deploy outranks behind and carries its reason", () => {
    const s = hostStatus(ok(build({}, { behind: 3, failed: "GitHub checks failed: check=failure" })));
    expect(s).toMatchObject({ state: "failed", message: "GitHub checks failed: check=failure" });
  });
  test("no deploy record", () => expect(hostStatus(ok(build({}, null))).state).toBe("no-deploy"));
  test("network failure is unreachable with a message, not a spinner", () => {
    const s = hostStatus({ kind: "network" });
    expect(s.state).toBe("unreachable");
    expect(s.message).toContain("did not answer");
  });
  test("401 and 403 are no permission", () => {
    expect(hostStatus({ kind: "error", status: 403, body: null }).state).toBe("no-access");
    expect(hostStatus({ kind: "error", status: 401, body: { error: "bad token" } })).toMatchObject({ state: "no-access", message: "bad token" });
  });
  test("a proxy 502 and an unknown shape are unreachable", () => {
    expect(hostStatus({ kind: "error", status: 502, body: { error: "remote host unavailable" } })).toMatchObject({ state: "unreachable", message: "remote host unavailable" });
    expect(hostStatus({ kind: "invalid", message: "x" }).state).toBe("unreachable");
  });
});

describe("restartNeeded", () => {
  test("equal heads: no", () => expect(restartNeeded(build())).toBe(false));
  test("boot head differs from the deployed sha: yes", () => expect(restartNeeded(build({ boot_head: "b".repeat(40) }))).toBe(true));
  test("unknown boot head or no deploy: no", () => {
    expect(restartNeeded(build({ boot_head: null }))).toBe(false);
    expect(restartNeeded(build({ boot_head: "b".repeat(40) }, null))).toBe(false);
  });
});

describe("needsAttention", () => {
  test("behind or failed on any host", () => {
    expect(needsAttention(["current", "behind"])).toBe(true);
    expect(needsAttention(["current", "failed"])).toBe(true);
  });
  test("up to date, unreachable, no permission and no deploy do not light the dot", () => {
    expect(needsAttention(["current", "unreachable", "no-access", "no-deploy"])).toBe(false);
    expect(needsAttention([])).toBe(false);
  });
});

describe("busy", () => {
  test("none", () => expect(busyWarning(build())).toBeNull());
  test("chats are cut, runs keep going", () => {
    const text = busyWarning(build({ busy: { chats_streaming: 2, runs_running: 1 } })) ?? "";
    expect(text).toContain("2 chats are streaming");
    expect(text).toContain("1 run node is running");
    expect(text).toContain("keep going");
  });
  test("confirm body repeats the busy warning", () => {
    expect(confirmBody("This PC", build({ busy: { chats_streaming: 1, runs_running: 0 } }))).toContain("1 chat is streaming");
    expect(confirmBody("This PC", null)).toContain("deploys it");
  });
});

describe("Agent Sandbox host", () => {
  test("a built build is never behind or failed, it updates with the image", () => {
    const status = hostStatus(ok(build({}, { behind: 3, failed: "x" })), "agent-sandbox");
    expect(status).toMatchObject({ state: "current", label: "Updates with the sandbox image" });
    expect(hostStatus(ok(build({}, { behind: 3 })), "win--agent-sandbox").state).toBe("current");
  });
  test("an unreachable one keeps its error message", () => {
    const result: ApiResult<BuildInfo> = { kind: "error", status: 502, body: { error: "Restart the sandbox autostart" } } as ApiResult<BuildInfo>;
    expect(hostStatus(result, "agent-sandbox").message).toBe("Restart the sandbox autostart");
  });
  test("the update block names the reason, and only for sandbox hosts", () => {
    expect(sandboxUpdateBlock("agent-sandbox")).toContain("sandbox image");
    expect(sandboxUpdateBlock("win--agent-sandbox")).toContain("inside the sandbox cluster");
    expect(sandboxUpdateBlock("windows-pc")).toBeNull();
    expect(sandboxUpdateBlock("local")).toBeNull();
  });
});

import type { UpdateStatus } from "../../../shared/dto/sandbox-update";
import { sandboxPressBlock, sandboxRowSummary } from "./updates-logic";

describe("sandboxRowSummary", () => {
  type Row = NonNullable<UpdateStatus["plan"]>["rows"][number];
  const row = (id: Row["id"], state: Row["state"], missingTotal: number): Row => ({ id, label: id, repo: `o/${id}`, runningRef: "r", runningSha: "a", masterSha: "b", state, missing: [], missingTotal, note: null });
  const status = (rows: Row[], state: UpdateStatus["state"] = "done"): UpdateStatus => ({ supported: true, state, message: "", stage: null, fix: null, rolledBack: false, plan: { checkedAt: "t", rows, toBuild: [], runningTasks: [] }, planError: null, startedAt: null, finishedAt: null, lineCount: 0, lines: [], history: [] });

  test("no data yet", () => expect(sandboxRowSummary(null)).toEqual({ version: "—", behind: "—", state: "Checking…" }));
  test("all current", () => expect(sandboxRowSummary(status([row("orch", "current", 0), row("llm-hub", "current", 0)]))).toEqual({ version: "2 images", behind: "0", state: "All images current" }));
  test("some behind names them and sums the commits", () => expect(sandboxRowSummary(status([row("orch", "behind", 3), row("llm-hub", "current", 0), row("dispatcher", "behind", 2)]))).toEqual({ version: "3 images", behind: "5", state: "2 of 3 images behind: orch, dispatcher" }));
  test("running shows Updating", () => expect(sandboxRowSummary(status([row("orch", "current", 0)], "running")).state).toBe("Updating…"));
  test("chart or values drift stays actionable, while unverified images and unhealthy state block", () => {
    const drifted = status([row("orch", "current", 0)]);
    drifted.plan!.drift = [{ kind: "values", actual: "old", desired: "merged", action: "run helm upgrade" }];
    expect(sandboxPressBlock(drifted, false, "Win")).toBeNull();
    drifted.plan!.imagesVerified = false;
    expect(sandboxPressBlock(drifted, false, "Win")).toContain("unverified");
    drifted.plan!.imagesVerified = true; drifted.plan!.healthy = false;
    expect(sandboxPressBlock(drifted, false, "Win")).toContain("unhealthy");
  });
});
