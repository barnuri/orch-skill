import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { orch, seedHome } from "../helpers/index.ts";

// Real command path (`dispatch.ts run autopilot --dry-run`) in an isolated seeded home, repeated ticks.
function setup(nodes: any[]) {
  const home = seedHome();
  const dir = join(home, "runs", "r1");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "state.json"), JSON.stringify({ run_id: "r1", title: "t", status: "running", idle_autopilot: true, edges: [["dep", "gap-R2-x"]], nodes }));
  writeFileSync(join(dir, "requirements.json"), JSON.stringify({ requirements: [
    { id: "R1", text: "held work", status: "open", nodes: [], evidence: [] },
    { id: "R2", text: "blocked gap", status: "open", nodes: [], evidence: [] },
    { id: "R3", text: "independent", status: "open", nodes: [], evidence: [] },
  ] }));
  return orch(home);
}
const held = [
  { id: "gap-R1-a", status: "waiting", hold: "paused for quota" },
  { id: "dep", status: "error" },
  { id: "gap-R2-x", status: "waiting" },
];

test("held/blocked replacement nodes are not replaced; independent work still starts; repeated ticks agree", async () => {
  const o = setup(held);
  for (let i = 0; i < 3; i++) {
    const r = await o("run", "autopilot", "r1", "--dry-run");
    expect(r.out).toContain("class R1 waiting-input");
    expect(r.out).toContain("class R2 waiting-input");
    expect(r.out).toContain("class R3 needs-implementer");
    expect(r.out).not.toMatch(/action: fix fix-(R1|R2)/);
    expect(r.out).toMatch(/action: fix fix-R3/);
  }
});

test("active control: a running node means the run is not idle and nothing is started", async () => {
  const o = setup([...held, { id: "live", status: "running" }]);
  const r = await o("run", "autopilot", "r1", "--dry-run");
  expect(r.out).not.toMatch(/action: fix/);
});
