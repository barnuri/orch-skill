import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { orch, seedHome, runState, autoCleanup } from "../helpers";
autoCleanup();

// Nodes carry no prompt, so a redispatch attempt prints "resume: <id> has no recorded prompt" and launches nothing.
function seed(home: string) {
  mkdirSync(join(home, "runs/g1"), { recursive: true });
  const nodes = [
    { id: "stopped-n", status: "stopped", session: "s1" },
    { id: "running-n", status: "running" },
    { id: "skipped-n", status: "skipped" },
  ];
  writeFileSync(join(home, "runs/g1/state.json"), JSON.stringify({ run_id: "g1", title: "t", status: "running", edges: [], paused: true, auto_resume: true, nodes }));
}

test("auto resume keeps stopped nodes stopped, still recovers running, across restarts", () => {
  const home = seedHome(), o = orch(home);
  seed(home);
  for (let i = 0; i < 3; i++) {
    const r = o("run", "resume", "g1");
    expect(r.all).toMatch(/resume: running-n has no recorded prompt/);
    expect(r.all).not.toMatch(/stopped-n/);
    expect(r.all).not.toMatch(/skipped-n/);
    const st = runState(home, "g1");
    const s = (id: string) => st.nodes.find((n: any) => n.id === id).status;
    expect([s("stopped-n"), s("skipped-n")]).toEqual(["stopped", "skipped"]);
    // simulate shutdown-pause again
    o("run", "pause", "g1");
  }
});

test("explicit resume --stopped still redispatches stopped nodes", () => {
  const home = seedHome(), o = orch(home);
  seed(home);
  const r = o("run", "resume", "g1", "--stopped");
  expect(r.all).toMatch(/resume: stopped-n has no recorded prompt/);
  expect(r.all).not.toMatch(/skipped-n/);
});
