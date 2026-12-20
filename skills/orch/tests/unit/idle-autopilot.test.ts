import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../helpers/index.ts";
import { classify, nextRolloutNode, unrolledLines, waitKind, fastFailedGapNodes, idleWithOpenWork, plan, planSignature, verifierProfileFor, type AutopilotConfig, type IdleNode, type IdleReq } from "../../core/runs/idle-autopilot.ts";
import { autopilotEnabled, builderProfile, gapDispatchArgs } from "../../core/commands/idle-autopilot.ts";
import { jobChildBusy } from "../../core/runs/stuck-after-result.ts";

const cfg = (o: Partial<AutopilotConfig> = {}): AutopilotConfig => ({ builderProfile: "build", verifyProfile: "check", profiles: ["build", "check", "other"], maxFixNodes: 4, maxAttempts: 3, nodeRules: "RULES", ...o });

function fixture(out: string): { nodes: IdleNode[]; reqs: IdleReq[] } {
  mkdirSync(join(out, "verify-R3"), { recursive: true });
  writeFileSync(join(out, "verify-R3", "evidence.md"), "# Verdict\nfail\n## Gaps\n- the export button is missing\n## Tests\nnone\n");
  const nodes: IdleNode[] = [
    { id: "impl-a", status: "done", profile: "build", result: { verdict: "full" } },
    { id: "impl-b", status: "done", profile: "check", result: { verdict: "full" } },
    { id: "verify-R3", status: "done", profile: "check", result: { verdict: "partial", follow_up: "x" } },
    { id: "ask-node", status: "done", profile: "build" },
    { id: "blk", status: "blocked-user", profile: "build" },
  ];
  const reqs: IdleReq[] = [
    { id: "R1", text: "one", status: "open", nodes: [], evidence: [] },
    { id: "R2", text: "two", status: "implemented", nodes: ["impl-b"], implemented_by: ["impl-b"] },
    { id: "R3", text: "three", status: "in_progress", nodes: ["impl-a", "verify-R3"], implemented_by: ["impl-a"], verifier: "verify-R3", evidence: [{ note: "verifier verify-R3 fail: gaps" }] },
    { id: "R4", text: "four", status: "open", nodes: ["blk"] },
    { id: "R5", text: "five", status: "open", nodes: ["ask-node"] },
    { id: "R6", text: "six", status: "open", nodes: [], needs_user: { reason: "pick a vendor" } },
    { id: "R7", text: "seven", status: "in_progress", nodes: ["impl-a"], implemented_by: ["impl-a"], evidence: [{ note: "verifier verify-R3 fail: other" }] },
    { id: "R8", text: "done", status: "done", nodes: [] },
  ];
  return { nodes, reqs };
}

describe("idle autopilot classes", () => {
  test("every class from data", () => {
    const out = tempDir();
    const { nodes, reqs } = fixture(out);
    const c = Object.fromEntries(classify(nodes, reqs, new Set(["ask-node"]), out).map((x) => [x.id, x]));
    expect(c.R1!.cls).toBe("needs-implementer");
    expect(c.R2!.cls).toBe("needs-verifier");
    expect(c.R3!.cls).toBe("needs-fix");
    expect(c.R3!.gaps).toBe("- the export button is missing");
    expect(c.R4!.cls).toBe("waiting-input");
    expect(c.R5!.cls).toBe("waiting-input");
    expect(c.R6!.cls).toBe("waiting-input");
    expect(c.R7!.cls).toBe("needs-fix");
    expect(c.R8).toBeUndefined();
  });

  test("idle detection: any running, waiting or dispatching node means not idle", () => {
    const reqs: IdleReq[] = [{ id: "R1", text: "", status: "open" }];
    expect(idleWithOpenWork({ status: "running", nodes: [{ id: "a", status: "done" }] }, reqs)).toBe(true);
    for (const s of ["running", "waiting", "dispatching"]) expect(idleWithOpenWork({ status: "running", nodes: [{ id: "a", status: s }] }, reqs)).toBe(false);
    expect(idleWithOpenWork({ status: "running", nodes: [] }, [{ id: "R1", text: "", status: "done" }])).toBe(false);
    expect(idleWithOpenWork({ status: "running", paused: true, nodes: [] }, reqs)).toBe(false);
  });
});

describe("idle autopilot plan", () => {
  test("B verifies, A and C group by implementer, D is the only message", () => {
    const out = tempDir();
    const { nodes, reqs } = fixture(out);
    const classes = classify(nodes, reqs, new Set(["ask-node"]), out);
    const a = plan("run1", nodes, reqs, classes, {}, cfg());
    expect(a.find((x) => x.kind === "verify")).toEqual({ kind: "verify", req: "R2", profile: "other" });
    const fixes = a.filter((x) => x.kind === "fix");
    expect(fixes.map((f: any) => [f.node, f.reqs])).toEqual([["fix-R1-a1", ["R1"]], ["fix-impl-a-a1", ["R3", "R7"]]].sort((x, y) => String(x[0]).localeCompare(String(y[0]))) as any);
    const fx = fixes.find((f: any) => f.node === "fix-impl-a-a1") as any;
    expect(fx.profile).toBe("build");
    expect(fx.prompt).toContain("RULES");
    expect(fx.prompt).toContain("the export button is missing");
    expect(fx.prompt).toContain('"three"');
    const msgs = a.filter((x) => x.kind === "message") as any[];
    expect(msgs).toHaveLength(1);
    expect(msgs[0].reqs).toEqual(["R4", "R5", "R6"]);
    expect(msgs[0].text).not.toContain("R1");
  });

  test("cap queues the rest; attempts cap marks needs-user; existing node is never added twice", () => {
    const nodes: IdleNode[] = [];
    const reqs: IdleReq[] = ["R1", "R2", "R3"].map((id) => ({ id, text: id, status: "open", evidence: [] }));
    const classes = classify(nodes, reqs, new Set(), tempDir());
    const a = plan("run1", nodes, reqs, classes, { R3: 3 }, cfg({ maxFixNodes: 1 }));
    expect(a.map((x) => x.kind)).toEqual(["needs-user", "fix", "queue"]);
    const again = plan("run1", [{ id: "fix-R1-a1", status: "done" }], reqs, classes, { R1: 0 }, cfg({ maxFixNodes: 1 }));
    expect(planSignature(again)).not.toContain("fix:fix-R1-a1");
    // Same inputs, same plan: the pass is deterministic.
    expect(planSignature(plan("run1", nodes, reqs, classes, { R3: 3 }, cfg({ maxFixNodes: 1 })))).toBe(planSignature(a));
  });

  test("verifier profile never fails when the configured one was used", () => {
    const nodes: IdleNode[] = [{ id: "i", profile: "check" }];
    const r: IdleReq = { id: "R1", text: "", status: "implemented", implemented_by: ["i"] };
    expect(verifierProfileFor(r, nodes, cfg())).toBe("other");
    expect(verifierProfileFor(r, [{ id: "i", profile: "build" }], cfg())).toBe("check");
  });

  test("gap node that failed in under 60 s is covered by the verifier", () => {
    const nodes: IdleNode[] = [
      { id: "gap-R1-1", status: "error", started_at: "2026-12-15T10:00:00Z", finished_at: "2026-12-15T10:00:07Z" },
      { id: "gap-R1-2", status: "error", started_at: "2026-12-15T10:00:00Z", finished_at: "2026-12-15T10:05:00Z" },
      { id: "verify-R1", status: "done" },
    ];
    const reqs: IdleReq[] = [{ id: "R1", text: "", status: "in_progress", nodes: ["gap-R1-1", "gap-R1-2"], verifier: "verify-R1" }];
    expect(fastFailedGapNodes(nodes, reqs)).toEqual([{ node: "gap-R1-1", by: "verify-R1" }]);
  });
});

describe("builder profile and gap dispatch", () => {
  const doc = { settings: { default_profile: "smart" }, profiles: { smart: { model: "hub-free-auto" }, exec: { model: "hub-copilot-mai-code-2" }, off: { model: "m", enabled: false } } };
  test("gap node dispatch carries the implementers' builder profile, not the default smart alias", () => {
    const run = { nodes: [{ id: "impl", status: "done", profile: "exec" }, { id: "gap-R1-1", status: "error", profile: "smart" }] };
    const p = builderProfile(run, doc, ["impl"]);
    expect(p).toBe("exec");
    const args = gapDispatchArgs("run1", "gap-R1-2", p, "do it");
    expect(args.slice(0, 7)).toEqual(["node", "dispatch", "run1", "gap-R1-2", "--force", "--profile", "exec"]);
    expect(doc.profiles[args[6] as "exec"].model).not.toBe("hub-free-auto");
  });
  test("run setting wins; disabled profiles never count; default is the last resort", () => {
    expect(builderProfile({ builder_profile: "exec", nodes: [] }, doc)).toBe("exec");
    expect(builderProfile({ builder_profile: "off", nodes: [] }, doc)).toBe("smart");
  });
  test("kill switch: on with a goal file, off otherwise, explicit setting wins", () => {
    expect(autopilotEnabled({})).toBe(false);
    expect(autopilotEnabled({ goal_file: "/g.md" })).toBe(true);
    expect(autopilotEnabled({ goal_file: "/g.md", idle_autopilot: false })).toBe(false);
    expect(autopilotEnabled({ idle_autopilot: true })).toBe(true);
    expect(autopilotEnabled({}, [{ status: "partial" }])).toBe(true);
    expect(autopilotEnabled({}, [{ status: "in_progress" }])).toBe(true);
    expect(autopilotEnabled({ idle_autopilot: false }, [{ status: "partial" }])).toBe(false);
    expect(autopilotEnabled({}, [{ status: "open" }])).toBe(false);
  });
});

describe("partial requirements", () => {
  const v = (id: string, follow_up: string): IdleNode => ({ id, status: "done", profile: "check", result: { verdict: "partial", follow_up } });
  const req = (id: string, status: string, verifier: string): IdleReq => ({ id, text: id, status, nodes: ["impl", verifier], implemented_by: ["impl"], verifier });
  const base: IdleNode[] = [{ id: "impl", status: "done", profile: "build", result: { verdict: "full" } }];

  test("status partial is open work: needs-fix with the verifier follow-up as gaps; idle detection sees it", () => {
    const nodes = [...base, v("verify-P1", "Add the export button to the Results page.")];
    const reqs = [req("P1", "partial", "verify-P1")];
    const [c] = classify(nodes, reqs, new Set(), tempDir());
    expect(c!.cls).toBe("needs-fix");
    expect(c!.gaps).toContain("export button");
    expect(idleWithOpenWork({ status: "running", nodes }, reqs)).toBe(true);
    const a = plan("r", nodes, reqs, [c!], {}, cfg());
    expect(a[0]!.kind).toBe("fix");
    expect(plan("r", nodes, reqs, [c!], { P1: 3 }, cfg())[0]!.kind).toBe("needs-user");
  });

  test("4 parallel fix nodes, the rest queued", () => {
    const nodes: IdleNode[] = [];
    const reqs: IdleReq[] = [];
    for (let i = 1; i <= 6; i++) {
      nodes.push({ id: `impl${i}`, status: "done", profile: "build" }, v(`verify-P${i}`, "Fix the parser."));
      reqs.push({ id: `P${i}`, text: "x", status: "partial", nodes: [`impl${i}`, `verify-P${i}`], implemented_by: [`impl${i}`], verifier: `verify-P${i}` });
    }
    const a = plan("r", nodes, reqs, classify(nodes, reqs, new Set(), tempDir()), {}, cfg());
    expect(a.filter((x) => x.kind === "fix")).toHaveLength(4);
    expect(a.filter((x) => x.kind === "queue")).toHaveLength(2);
  });

  test("waitKind: only rollout, only quota, or real work", () => {
    expect(waitKind("Roll out agent-sandbox 875adc5 and show the running sha.")).toBe("rollout");
    expect(waitKind("PC rollout did not apply; roll out and confirm running sha")).toBe("rollout");
    expect(waitKind("Task waits on model quota (429 from every free source).")).toBe("quota");
    expect(waitKind("Worker image lacks kiro-cli. Roll out the image.")).toBe("");
    expect(waitKind("")).toBe("");
  });

  test("unrolled queue lines are those after the last DONE line", () => {
    expect(unrolledLines("a\nrelease-train-r6 DONE-AGAIN: x\nb\nc\n")).toEqual(["b", "c"]);
    expect(unrolledLines("a\nrelease-train-r6 DONE\n")).toEqual([]);
    expect(nextRolloutNode([{ id: "release-train-r6" }, { id: "release-train-r2" }])).toBe("release-train-r7");
  });

  test("waiting-rollout starts one rollout-owner node when the queue has lines; waiting-quota only waits", () => {
    const nodes = [...base, v("verify-W1", "Roll out the dispatcher image and confirm the running sha."), v("verify-W2", "Waiting on quota: every source is out of quota."), { id: "release-train-r6", status: "done", profile: "ops" }];
    const reqs = [req("W1", "partial", "verify-W1"), req("W2", "in_progress", "verify-W2")];
    const classes = classify(nodes, reqs, new Set(), tempDir());
    expect(classes.map((c) => c.cls)).toEqual(["waiting-rollout", "waiting-quota"]);
    const withQueue = plan("r", nodes, reqs, classes, {}, cfg({ rolloutQueue: ["line"], rolloutProfile: "ops", rolloutPrompt: "roll" }));
    expect(withQueue.map((a) => a.kind)).toEqual(["rollout", "message"]);
    expect(withQueue[0]).toMatchObject({ node: "release-train-r7", reqs: ["W1"], profile: "ops" });
    expect(planSignature(withQueue)).toContain("rollout:release-train-r7");
    const empty = plan("r", nodes, reqs, classes, {}, cfg({ rolloutQueue: [], rolloutPrompt: "roll" }));
    expect(empty.map((a) => a.kind)).toEqual(["message"]);
    expect(empty.some((a) => a.kind === "fix")).toBe(false);
    const busy = [...nodes, { id: "release-train-r7", status: "running" }];
    expect(plan("r", busy, reqs, classes, {}, cfg({ rolloutQueue: ["line"], rolloutPrompt: "roll" })).some((a) => a.kind === "rollout")).toBe(false);
  });
});

describe("finished but alive: busy child suppresses the report", () => {
  test("a busy descendant or a fresh out file is busy; an idle tree is not", () => {
    const home = tempDir();
    mkdirSync(join(home, "jobs", "j1"), { recursive: true });
    writeFileSync(join(home, "jobs", "j1", "pid"), "100\n");
    const n = { id: "n1", job_id: "j1" };
    const now = Date.now();
    expect(jobChildBusy(home, "r", n, now, [{ pid: 101, ppid: 100, cpu: 0, stat: "S" }])).toBe(false);
    expect(jobChildBusy(home, "r", n, now, [{ pid: 101, ppid: 100, cpu: 0, stat: "S" }, { pid: 102, ppid: 101, cpu: 40, stat: "S" }])).toBe(true);
    expect(jobChildBusy(home, "r", n, now, [{ pid: 101, ppid: 100, cpu: 90, stat: "R+" }])).toBe(false);
    expect(jobChildBusy(home, "r", n, now, [{ pid: 101, ppid: 100, cpu: 0, stat: "S" }, { pid: 102, ppid: 101, cpu: 0, stat: "R+" }])).toBe(true);
    mkdirSync(join(home, "runs", "r", "out", "n1"), { recursive: true });
    writeFileSync(join(home, "runs", "r", "out", "n1", "build.log"), "x");
    expect(jobChildBusy(home, "r", n, now, [])).toBe(true);
    expect(jobChildBusy(home, "r", n, now + 6 * 60_000, [])).toBe(false);
  });
});

describe("waiting-setup", () => {
  test("a gap that names a missing owner prerequisite is waiting-setup, not a fix round or needs-user", () => {
    const out = tempDir("ap-setup");
    mkdirSync(join(out, "verify-R9"), { recursive: true });
    writeFileSync(join(out, "verify-R9", "evidence.md"), "# Verdict\nfail\n## Gaps\n- weekly job not run live: minikube Stopped\n");
    const nodes: IdleNode[] = [{ id: "impl", status: "done", profile: "build" }, { id: "verify-R9", status: "done", profile: "check", result: { verdict: "partial" } }];
    const reqs: IdleReq[] = [{ id: "R9", text: "nine", status: "in_progress", nodes: ["impl", "verify-R9"], implemented_by: ["impl"], verifier: "verify-R9", needs_user: { reason: "idle autopilot ran 3 fix rounds and R9 is still needs-fix" } }];
    const missing = classify(nodes, reqs, new Set(), out, new Map([["minikube", false]]));
    expect(missing[0]?.cls).toBe("waiting-setup");
    expect(missing[0]?.setup).toBe("minikube");
    const actions = plan("run", nodes, reqs, missing, { R9: 3 }, cfg());
    expect(actions.some((a) => a.kind === "fix" || a.kind === "needs-user")).toBe(false);
    expect(actions.find((a) => a.kind === "message")?.kind === "message" ? (actions.find((a) => a.kind === "message") as { text: string }).text : "").toContain("waiting-setup: R9 (Setup card minikube)");
    const ok = classify(nodes, [{ ...reqs[0]!, needs_user: null }], new Set(), out, new Map([["minikube", true]]));
    expect(ok[0]?.cls).toBe("needs-fix");
  });
});

describe("sendMessage (coordinator tell)", () => {
  const { mkdtempSync, readFileSync, existsSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  async function setup(script: string) {
    const home = mkdtempSync(join(tmpdir(), "ap-msg-"));
    const run = "r1";
    mkdirSync(join(home, "runs", run, "inbox", "orch"), { recursive: true });
    writeFileSync(join(home, "runs", run, "state.json"), JSON.stringify({ id: run, nodes: [] }));
    const bin = join(home, "fake.ts");
    writeFileSync(bin, script);
    process.env.ORCH_AUTOPILOT_BIN = bin;
    process.env.HARNESS_ORCH_HOME = home;
    // BIN is read at import: load a fresh copy
    const mod = await import(`../../core/commands/idle-autopilot.ts?${Math.random()}`);
    return { home, run, mod };
  }
  const queue = `import {writeFileSync,mkdirSync,readdirSync} from "node:fs";import {join} from "node:path";
const d=join(process.env.HARNESS_ORCH_HOME!,"runs","r1","inbox","orch");mkdirSync(d,{recursive:true});
writeFileSync(join(d,(readdirSync(d).length+1)+".json"),JSON.stringify({from:"watchdog",kind:"tell",text:process.argv[6]}));`;
  const last = (home: string) => JSON.parse(readFileSync(join(home, "runs", "r1", "state.json"), "utf8")).idle_autopilot_state?.last_message;
  test("pre-enqueue failure leaves last_message unset, then success sets it", async () => {
    const h = await setup(`process.exit(75)`);
    expect(await h.mod.sendMessage(h.home, h.run, { text: "SECRET-PAYLOAD" })).toBe("failed");
    expect(last(h.home)).toBeUndefined();
    const ev = existsSync(join(h.home, "runs", "r1", "events.jsonl")) ? readFileSync(join(h.home, "runs", "r1", "events.jsonl"), "utf8") : "";
    expect(ev).not.toContain("SECRET-PAYLOAD");
    writeFileSync(join(h.home, "fake.ts"), queue);
    const h2 = await setup(queue);
    expect(await h2.mod.sendMessage(h2.home, h2.run, { text: "m" })).toBe("sent");
    expect(last(h2.home)).toBe("m");
  });
  test("post-write failure counts as queued, no resend", async () => {
    const h = await setup(queue + `\nprocess.exit(1)`);
    expect(await h.mod.sendMessage(h.home, h.run, { text: "m" })).toBe("queued-despite-error");
    expect(last(h.home)).toBe("m");
  });
  test("an older identical queued message does not mask a new failure", async () => {
    const h = await setup(`process.exit(1)`);
    writeFileSync(join(h.home, "runs", "r1", "inbox", "orch", "1.json"), JSON.stringify({ from: "watchdog", kind: "tell", text: "m" }));
    expect(await h.mod.sendMessage(h.home, h.run, { text: "m" })).toBe("failed");
  });
});
