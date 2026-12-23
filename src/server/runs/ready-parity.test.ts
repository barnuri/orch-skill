import { describe, expect, test } from "bun:test";
import { decide, type RunState } from "./auto-dispatch";
import { nodeStateOf, schedulerStates, settledFor } from "../../../skills/orch/core/runs/projection";

const run = (nodes: unknown[], edges: [string, string][] = []): RunState => ({ auto_dispatch: true, default_profile: "p", nodes, edges } as unknown as RunState);
const W = (id: string, extra: object = {}): unknown => ({ id, status: "waiting", label: id, prompt: "x", ...extra });

describe("ready rule parity", () => {
  test("held node is skipped and takes no slot from a ready node", () => {
    const s = run([W("a", { hold: "wait for user" }), W("b")]);
    const d = decide(s, 1);
    expect(d[0]).toEqual({ node: "a", action: "skip", reason: "held: wait for user" });
    expect(d[1]?.action).toBe("start");
    expect(schedulerStates(s as never, 1).get("a")!.state).toBe("held");
  });
  test("handoff grace: fresh done dep without handoff is unmet; with handoff or expired it is met", () => {
    const fresh = new Date().toISOString();
    const old = new Date(Date.now() - 300_000).toISOString();
    const nodes = (f: string): unknown[] => [{ id: "a", status: "done", finished: f }, W("b")];
    const s = (f: string): RunState => run(nodes(f), [["a", "b"]]);
    const no = settledFor(nodes(fresh) as never, () => false);
    const yes = settledFor(nodes(fresh) as never, () => true);
    expect(nodeStateOf(s(fresh) as never, ((s(fresh).nodes ?? []) as never[])[1]!, { settled: no }).state).toBe("blocked");
    expect(nodeStateOf(s(fresh) as never, ((s(fresh).nodes ?? []) as never[])[1]!, { settled: yes }).state).toBe("ready");
    expect(settledFor(nodes(old) as never, () => false)("a")).toBe(true);
    expect(decide(s(fresh), 4, no)[0]?.action).toBe("skip");
  });
  test("profile cap contention: advance and engine agree", () => {
    const s = run([{ id: "r", status: "running", profile: "p" }, W("b"), W("c", { profile: "q" })]);
    const cap = (p: string): number => (p === "p" ? 1 : 5);
    const eng = decide(s, 9, undefined, cap);
    const sch = schedulerStates(s as never, 9, false, { profileCap: cap, defaultProfile: "p" });
    expect(eng.find((x) => x.node === "b")?.action).toBe("skip");
    expect(sch.get("b")!.state).toBe("queued");
    expect(eng.find((x) => x.node === "c")?.action).toBe("start");
    expect(sch.get("c")!.state).toBe("ready");
  });
});
