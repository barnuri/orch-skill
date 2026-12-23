// test-tier: slow (real dispatch.ts processes)
// Real `run autopilot` (forced --dry-run so no node is spawned: the external spawn is the only fake) and real
// `run messages retry` -> coordSweep, driven by the real WatchdogService on a fake clock.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TempHome } from "../test-support/temp-home";
import { WatchdogService } from "./watchdog-service";

const REAL = resolve(import.meta.dir, "../../../skills/orch/scripts/dispatch.ts");
const dir = mkdtempSync(join(tmpdir(), "wd-real-"));
const WRAP = join(dir, "wrap.ts");
writeFileSync(WRAP, `#!/usr/bin/env bun
import { appendFileSync } from "node:fs";
const a = process.argv.slice(2);
const home = process.env.HARNESS_ORCH_HOME ?? "";
const real = a[0] === "run" && (a[1] === "autopilot" || (a[1] === "messages" && a[3] === "retry"));
appendFileSync(home + "/calls", a.join(" ") + "\\n");
if (!real) process.exit(0);
const args = a[1] === "autopilot" ? [...a, "--dry-run"] : a;
const p = Bun.spawn([process.execPath, ${JSON.stringify(REAL)}, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ORCH_SETUP_PROBE: "0", ORCH_HERDR: "0" } });
const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text());
appendFileSync(home + "/real-out", "## " + a.join(" ") + "\\n" + out + "\\n");
process.exit(await p.exited);
`);
chmodSync(WRAP, 0o755);
let prev: string | undefined;
beforeAll(() => { prev = process.env["ORCH_DISPATCH"]; process.env["ORCH_DISPATCH"] = WRAP; });
afterAll(() => { if (prev === undefined) delete process.env["ORCH_DISPATCH"]; else process.env["ORCH_DISPATCH"] = prev; });

const T0 = Date.parse("2026-12-23T10:00:00Z");
const rd = (h: TempHome, f: string): string => (existsSync(h.resolve(f)) ? readFileSync(h.resolve(f), "utf8") : "");
const calls = (h: TempHome, p: string): string[] => rd(h, "calls").split("\n").filter((l) => l.startsWith(p));
function mk(home: TempHome, clock: { ms: number }): WatchdogService {
  return new WatchdogService(home.path, { now: () => new Date(clock.ms), log: () => undefined, health: () => null, pidAlive: () => true, watchAlive: () => true });
}
const tickOf = (dog: WatchdogService) => async (): Promise<void> => { dog.engine.evaluate("r1"); await Promise.all([...dog.inflight, ...dog.engine.inflight]); };

test("F31: after 3 passes setup is restored; the 15 min pass then plans a real action, and the held node stays held", async () => {
  const home = TempHome.create();
  const clock = { ms: T0 };
  const dog = mk(home, clock);
  const tick = tickOf(dog);
  home.write("runs/r1/state.json", JSON.stringify({ run_id: "r1", title: "t", status: "running", goal_file: "/goal.md", idle_autopilot: true, edges: [],
    nodes: [{ id: "impl", status: "done", profile: "claude-default", result: { verdict: "partial", follow_up: "live run needs minikube cluster" } }, { id: "gap-R1-a", status: "waiting", hold: "paused for quota" }] }));
  home.write("runs/r1/requirements.json", JSON.stringify({ requirements: [
    { id: "R9", text: "needs minikube", status: "in_progress", nodes: ["impl"], implemented_by: ["impl"] },
    { id: "R1", text: "held work", status: "open", nodes: [], evidence: [] }] }));
  process.env["ORCH_SETUP_MISSING"] = "minikube";
  const step = async (ms: number): Promise<void> => { clock.ms += ms; await tick(); };
  try {
    await tick();
    await step(30_000);
    for (let i = 0; i < 2; i++) await step(900_000);
    expect(calls(home, "run autopilot").length).toBe(3);
    expect(rd(home, "real-out")).toContain("class R9 waiting-setup");
    expect(rd(home, "real-out")).not.toMatch(/action: (fix|verify) .*R9/);
    delete process.env["ORCH_SETUP_MISSING"];
    process.env["ORCH_SETUP_OK"] = "minikube";
    await step(900_000);
    expect(calls(home, "run autopilot").length).toBe(4);
    const last = rd(home, "real-out").split("## ").filter(Boolean).at(-1)!;
    expect(last).not.toContain("waiting-setup");
    expect(last).toMatch(/action: (fix|verify)/);
    expect(last).toContain("class R1 waiting-input"); // hold kept
    expect(last).not.toMatch(/action: fix fix-R1/);
    await step(60_000);
    expect(calls(home, "run autopilot").length).toBe(4); // 15 min cadence, not sooner
  } finally {
    delete process.env["ORCH_SETUP_OK"]; delete process.env["ORCH_SETUP_MISSING"];
    home.dispose();
  }
});

test("F32: a stale pending coordinator tell reaches the real coordSweep once per cadence, with no duplicate delivery", async () => {
  const home = TempHome.create();
  const clock = { ms: Date.now() };
  const dog = mk(home, clock);
  const tick = tickOf(dog);
  home.write("runs/r1/state.json", JSON.stringify({ run_id: "r1", title: "t", status: "running", edges: [], nodes: [{ id: "a", status: "running" }], coordinator: { pane_id: "p0", unreachable: null } }));
  home.write("runs/r1/inbox/orch/m1.json", JSON.stringify({ id: "m1", from: "a", to: "orch", kind: "tell", text: "hi", status: "pending", delivered_at: null, tries: 0 }));
    await tick();
  expect(calls(home, "run messages r1 retry").length).toBe(0); // fresh tell: delivery in progress
  clock.ms += 120_000;
  await tick();
  expect(calls(home, "run messages r1 retry").length).toBe(1);
  expect(rd(home, "real-out")).toContain("m1 unreachable");
  const n = readdirSync(home.resolve("runs/r1/inbox/orch")).length;
  clock.ms += 5_000; await tick(); // inside COORD_EVERY_MS
  expect(calls(home, "run messages r1 retry").length).toBe(1);
  expect(readdirSync(home.resolve("runs/r1/inbox/orch")).length).toBe(n);
  home.dispose();
});
