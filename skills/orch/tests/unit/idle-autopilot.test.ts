import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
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

describe("finished but alive: linked directories are not local work", () => {
  test("symlinked dir ignored, file symlink and local edit count, old job is not busy", () => {
    const home = tempDir();
    mkdirSync(join(home, "jobs", "j1"), { recursive: true });
    writeFileSync(join(home, "jobs", "j1", "pid"), "100\n");
    const n = { id: "n1", job_id: "j1" };
    const out = join(home, "runs", "r", "out", "n1");
    mkdirSync(out, { recursive: true });
    const ext = tempDir();
    mkdirSync(join(ext, "d"));
    writeFileSync(join(ext, "f.log"), "x");
    symlinkSync(join(ext, "d"), join(out, "linked"));
    const now = Date.now();
    const old = new Date(now - 10 * 60_000);
    expect(jobChildBusy(home, "r", n, now, [])).toBe(false);
    symlinkSync(join(ext, "f.log"), join(out, "filelink.log"));
    expect(jobChildBusy(home, "r", n, now, [])).toBe(true);
    utimesSync(join(ext, "f.log"), old, old);
    expect(jobChildBusy(home, "r", n, now, [])).toBe(false);
    writeFileSync(join(out, "build.log"), "y");
    expect(jobChildBusy(home, "r", n, now, [])).toBe(true);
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


describe("runAutopilot message branch (injected delivery)", () => {
  const { readFileSync, existsSync, readdirSync } = require("node:fs");
  const RUN = "r1";
  let seq = 0;
  async function setup() {
    const home = join(tempDir(), `ap-msg-${seq++}`);
    mkdirSync(join(home, "runs", RUN, "inbox", "orch"), { recursive: true });
    writeFileSync(join(home, "runs", RUN, "state.json"), JSON.stringify({ id: RUN, status: "running", nodes: [], idle_autopilot: true }));
    writeFileSync(join(home, "runs", RUN, "requirements.json"), JSON.stringify({ requirements: [{ id: "R1", status: "partial", text: "t", needs_user: { reason: "pick one", at: "x" }, evidence: [], nodes: [], created: "x", updated: "x" }] }));
    process.env.HARNESS_ORCH_HOME = home;
    process.env.ORCH_SETUP_PROBE = "0";
    return home;
  }
  const mod = () => import("../../core/commands/idle-autopilot.ts");
  const state = (home: string) => JSON.parse(readFileSync(join(home, "runs", RUN, "state.json"), "utf8"));
  const last = (home: string) => state(home).idle_autopilot_state?.last_message;
  const queued = (home: string) => readdirSync(join(home, "runs", RUN, "inbox", "orch")).filter((n: string) => n.endsWith(".json"));
  const events = (home: string) => { const f = join(home, "runs", RUN, "events.jsonl"); return existsSync(f) ? readFileSync(f, "utf8") : ""; };
  const quiet = async (f: () => Promise<unknown>) => { const w = process.stdout.write; process.stdout.write = (() => true) as any; try { return await f(); } finally { process.stdout.write = w; } };

  test("enqueue failure keeps last_message, retry succeeds, then dedupes", async () => {
    const home = await setup();
    const m = await mod();
    const seqFile = join(home, "runs", RUN, "inbox", ".seq");
    mkdirSync(seqFile, { recursive: true }); // .seq is a directory: inboxNew throws before any queue file
    writeFileSync(join(home, "runs", RUN, "state.json"), JSON.stringify({ ...state(home), idle_autopilot_state: { last_message: "OLD" } }));
    const calls: string[] = [];
    const deliver = async (_h: string, _r: string, p: string) => (calls.push(p), "pending");
    await quiet(() => m.runAutopilot([RUN, "--force"], { deliver }));
    expect(last(home)).toBe("OLD");
    expect(queued(home)).toEqual([]);
    expect(calls).toEqual([]);
    expect(events(home)).toContain("enqueue error");
    expect(events(home)).not.toContain("pick one");
    require("node:fs").rmdirSync(seqFile);
    await quiet(() => m.runAutopilot([RUN, "--force"], { deliver }));
    expect(queued(home).length).toBe(1);
    expect(calls.length).toBe(1);
    expect(last(home)).toContain("pick one");
    expect(events(home)).toContain('"kind":"message"');
    await quiet(() => m.runAutopilot([RUN, "--force"], { deliver }));
    expect(queued(home).length).toBe(1);
  });

  test("pending delivery result still counts as accepted", async () => {
    const home = await setup();
    const m = await mod();
    expect(await m.sendMessage(home, RUN, { text: "hi" }, { deliver: async () => "pending" })).toBe("sent");
    expect(last(home)).toBe("hi");
    expect(await m.sendMessage(home, RUN, { text: "hi" }, { deliver: async () => "pending" })).toBe("deduped");
    expect(queued(home).length).toBe(1);
  });

  test("exception after the write keeps the mark and does not resend", async () => {
    const home = await setup();
    const m = await mod();
    const boom = async () => { throw new Error("SECRET-PAYLOAD"); };
    expect(await m.sendMessage(home, RUN, { text: "hi" }, { deliver: boom })).toBe("queued-despite-error");
    expect(last(home)).toBe("hi");
    expect(events(home)).not.toContain("SECRET-PAYLOAD");
    expect(await m.sendMessage(home, RUN, { text: "hi" }, { deliver: boom })).toBe("deduped");
    expect(queued(home).length).toBe(1);
  });

  test("A mark fails, A retried, B, then A again: the recurring A is a new transition and queues", async () => {
    const home = await setup();
    const m = await mod();
    const d = { deliver: async () => "pending" };
    const failMark = async () => { throw new Error("x"); };
    expect(await m.sendMessage(home, RUN, { text: "A" }, { ...d, beforeMark: failMark })).toBe("queued-despite-error");
    expect(await m.sendMessage(home, RUN, { text: "A" }, d)).toBe("sent");
    expect(queued(home).length).toBe(1); // retry of A before B reuses the receipt
    expect(await m.sendMessage(home, RUN, { text: "B" }, d)).toBe("sent");
    expect(await m.sendMessage(home, RUN, { text: "A" }, d)).toBe("sent");
    expect(queued(home).length).toBe(3);
  });

  test("concurrent identical texts enqueue once", async () => {
    const home = await setup();
    const m = await mod();
    const r = await Promise.all([1, 2, 3, 4].map(() => m.sendMessage(home, RUN, { text: "same" }, { deliver: async () => "pending" })));
    expect(queued(home).length).toBe(1);
    expect(r.filter((x: string) => x === "sent").length).toBe(1);
  });

  test("mark failure after durable enqueue: next tick and a process-state reset queue and post once", async () => {
    const home = await setup();
    const m = await mod();
    const posts: string[] = [];
    const deliver = async (_h: string, _r: string, p: string) => (posts.push(p), "pending");
    const beforeMark = async () => { throw new Error("mark boom"); };
    await quiet(() => m.runAutopilot([RUN, "--force"], { deliver, beforeMark }));
    expect(queued(home).length).toBe(1);
    expect(last(home)).toBeUndefined();
    expect(posts).toEqual([]);
    // next tick, real sweep path: retry finds the receipt, no second queue file
    await quiet(() => m.runAutopilot([RUN, "--force"], { deliver }));
    expect(queued(home).length).toBe(1);
    expect(posts.length).toBe(1);
    expect(last(home)).toContain("pick one");
    await quiet(() => m.runAutopilot([RUN, "--force"], { deliver }));
    expect(queued(home).length).toBe(1);
    expect(posts.length).toBe(1);
  });

  test("changed text after a failed mark is a new message; a recurring a after b queues", async () => {
    const home = await setup();
    const m = await mod();
    const d = async () => "pending";
    expect(await m.sendMessage(home, RUN, { text: "a" }, { deliver: d, beforeMark: async () => { throw new Error("x"); } })).toBe("queued-despite-error");
    expect(await m.sendMessage(home, RUN, { text: "b" }, { deliver: d })).toBe("sent");
    expect(queued(home).length).toBe(2);
    expect(await m.sendMessage(home, RUN, { text: "a" }, { deliver: d })).toBe("sent");
    expect(queued(home).length).toBe(3);
  });

  test("generation: bumped with last_message, legacy state starts at 0, receipts stay bounded", async () => {
    const home = await setup();
    const m = await mod();
    const d = { deliver: async () => "pending" };
    const gen = () => state(home).idle_autopilot_state?.message_gen;
    writeFileSync(join(home, "runs", RUN, "state.json"), JSON.stringify({ ...state(home), idle_autopilot_state: { last_message: "OLD" } })); // legacy: no generation
    expect(gen()).toBeUndefined();
    for (const t of ["A", "B", "A", "B", "A", "B"]) expect(await m.sendMessage(home, RUN, { text: t }, d)).toBe("sent");
    expect(gen()).toBe(6);
    expect(queued(home).length).toBe(6);
    const idem = join(home, "runs", RUN, "inbox", ".idem");
    expect(readdirSync(idem).length).toBe(1); // only the newest done receipt stays
  });

  // Cross-process: each step is its own bun process; a loopback fake counts the posts.
  for (const sweepEach of [true, false]) {
    test(`repeat pair B,A(mark fails),A(close fails),B,A across processes posts four times (sweep ${sweepEach ? "after each step" : "at the end"})`, async () => {
      const { chmodSync } = require("node:fs");
      const home = join(tempDir(), `ap-x-${seq++}`);
      mkdirSync(join(home, "runs", RUN, "inbox", "orch"), { recursive: true });
      const log = join(home, "posts.log"); writeFileSync(log, "");
      writeFileSync(join(home, "state-extra"), "");
      const fake = join(home, "fake.ts");
      writeFileSync(fake, `import { appendFileSync } from "node:fs";
const s = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(r) { const u = new URL(r.url);
 if (u.pathname === "/api/info") return Response.json({ ok: true });
 if (u.pathname.endsWith("/prompt")) { appendFileSync(${JSON.stringify(log)}, (await r.text()) + "\\n"); return Response.json({ data: {} }); }
 return new Response("{}", { status: 404 }); } });
console.log("PORT" + s.port);`);
      const srv = Bun.spawn([process.execPath, fake], { stdout: "pipe" });
      try {
        const port = /PORT(\d+)/.exec(new TextDecoder().decode((await srv.stdout.getReader().read()).value))![1];
        writeFileSync(join(home, "svc.json"), JSON.stringify({ url: `http://127.0.0.1:${port}`, password: "p", version: "1", pid: 1 }));
        writeFileSync(join(home, "runs", RUN, "state.json"), JSON.stringify({ id: RUN, status: "running", nodes: [], coordinator: { session_id: "ses_fake", transport: "session" }, idle_autopilot: true }));
        writeFileSync(join(home, "runs", RUN, "requirements.json"), JSON.stringify({ requirements: [] }));
        const step = join(home, "step.ts");
        const dir = join(import.meta.dir, "..", "..", "core", "commands");
        writeFileSync(step, `const [op, text] = process.argv.slice(2);
const ap = await import(${JSON.stringify(join(dir, "idle-autopilot.ts"))}); const inbox = await import(${JSON.stringify(join(dir, "inbox.ts"))});
const home = process.env.HARNESS_ORCH_HOME!;
if (op === "send") console.log(await ap.sendMessage(home, "r1", { text }));
if (op === "sendfail") console.log(await ap.sendMessage(home, "r1", { text }, { beforeMark: async () => { throw new Error("x"); } }));
if (op === "sweep") await inbox.coordSweep(home, "r1");`);
        const run = async (op: string, text = "") => {
          const p = Bun.spawn([process.execPath, step, op, text], { env: { ...process.env, HARNESS_ORCH_HOME: home, ORCH_SETUP_PROBE: "0", ORCH_OPENCODE_SERVICE_JSON: join(home, "svc.json") }, stdout: "pipe", stderr: "pipe" });
          const out = await new Response(p.stdout).text(); await p.exited; return out.trim();
        };
        const idem = join(home, "runs", RUN, "inbox", ".idem");
        const after = async () => { if (sweepEach) await run("sweep"); };
        await run("send", "B"); await after();
        expect(await run("sendfail", "A")).toBe("queued-despite-error"); await after();
        chmodSync(idem, 0o500); await run("send", "A"); chmodSync(idem, 0o700); await after(); // retry: delivered, receipt close fails
        await run("send", "B"); await after();
        await run("send", "A"); await run("sweep");
        expect(queued(home).length).toBe(4);
        expect(readFileSync(log, "utf8").split("\n").filter(Boolean).length).toBe(4);
      } finally { srv.kill(); }
    }, 60000);
  }
});
