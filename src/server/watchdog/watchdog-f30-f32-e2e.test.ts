// test-tier: slow (fake-dispatch processes)
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TempHome } from "../test-support/temp-home";
import { WatchdogService } from "./watchdog-service";

// Fake transport: `node retry` exits 75 twice (lock/breaker/live refusal), then 0. `run messages retry` delivers every
// pending tell in the inbox (marks it delivered) and logs one transport call per delivery.
const dir = mkdtempSync(join(tmpdir(), "f30-f32-"));
const FAKE = join(dir, "fake-dispatch.ts");
writeFileSync(FAKE, `#!/usr/bin/env bun
import { appendFileSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const a = process.argv.slice(2);
const home = process.env.HARNESS_ORCH_HOME ?? "";
if (a[0] === "node" && a[1] === "retry") {
  appendFileSync(home + "/retries", a.join(" ") + "\\n");
  const n = readFileSync(home + "/retries", "utf8").split("\\n").filter(Boolean).length;
  process.exit(n <= 2 ? 75 : 0);
}
if (a[0] === "run" && a[1] === "messages") {
  const inbox = home + "/runs/r1/inbox/orch";
  for (const f of readdirSync(inbox)) {
    const m = JSON.parse(readFileSync(inbox + "/" + f, "utf8"));
    if (m.status !== "pending") continue;
    appendFileSync(home + "/transport", f + "\\n");
    writeFileSync(inbox + "/" + f, JSON.stringify({ ...m, status: "delivered" }));
  }
  process.exit(0);
}
if (a[0] === "node" && (a[1] === "tell" || a[1] === "update")) process.exit(0);
process.exit(0);
`);
chmodSync(FAKE, 0o755);
let prev: string | undefined;
beforeAll(() => { prev = process.env["ORCH_DISPATCH"]; process.env["ORCH_DISPATCH"] = FAKE; });
afterAll(() => { if (prev === undefined) delete process.env["ORCH_DISPATCH"]; else process.env["ORCH_DISPATCH"] = prev; });

const T0 = Date.parse("2026-12-23T10:00:00Z");
const mk = (home: TempHome, clock: { ms: number }): WatchdogService =>
  new WatchdogService(home.path, { now: () => new Date(clock.ms), log: () => undefined, health: () => null, pidAlive: () => true, watchAlive: () => true });
const lines = (home: TempHome, f: string): string[] => (existsSync(home.resolve(f)) ? readFileSync(home.resolve(f), "utf8").split("\n").filter(Boolean) : []);

test("F30: repeated transient refusals (rc 75) rearm each time; a success claim survives a watchdog restart", async () => {
  const home = TempHome.create();
  const clock = { ms: T0 };
  let dog = mk(home, clock);
  const node = { id: "a", status: "error", error: "ended early without handoff", attempts: [], next_retry_at: new Date(T0 - 1000).toISOString() };
  home.write("runs/r1/state.json", JSON.stringify({ run_id: "r1", status: "running", auto_dispatch: false, nodes: [node], edges: [], coordinator: { pane_id: "p0", unreachable: null } }));
  const claim = join(home.path, "watchdog", "r1", "claims", "unverified-a@0");
  const tick = async (): Promise<void> => { dog.engine.evaluate("r1"); await Promise.all([...dog.inflight, ...dog.engine.inflight]); };
  await tick(); expect(lines(home, "retries").length).toBe(1); expect(existsSync(claim)).toBe(false);
  clock.ms += 1000; await tick(); expect(lines(home, "retries").length).toBe(2); expect(existsSync(claim)).toBe(false);
  clock.ms += 1000; await tick(); expect(lines(home, "retries").length).toBe(3); expect(existsSync(claim)).toBe(true);
  dog = mk(home, clock); // restart: new service instance, same home
  for (let i = 0; i < 3; i++) { clock.ms += 1000; await tick(); }
  expect(lines(home, "retries").length).toBe(3);
  home.dispose();
});

test("F32: a stale pending coordinator tell is swept and delivered once; no duplicate transport on later sweeps", async () => {
  const home = TempHome.create();
  const clock = { ms: Date.now() };
  const dog = mk(home, clock);
  home.write("runs/r1/state.json", JSON.stringify({ run_id: "r1", status: "running", auto_dispatch: false, nodes: [{ id: "a", status: "running" }], edges: [], coordinator: { pane_id: "p0", unreachable: null } }));
  home.write("runs/r1/inbox/orch/t1.json", JSON.stringify({ status: "pending", text: "hi" }));
  const tick = async (): Promise<void> => { dog.engine.evaluate("r1"); await Promise.all([...dog.inflight, ...dog.engine.inflight]); };
  await tick();
  expect(lines(home, "transport")).toEqual([]); // fresh pending tell: delivery in progress, no sweep yet
  clock.ms += 120_000;
  await tick();
  expect(lines(home, "transport")).toEqual(["t1.json"]);
  for (let i = 0; i < 4; i++) { clock.ms += 600_000; await tick(); }
  expect(lines(home, "transport")).toEqual(["t1.json"]); // delivered once
  home.dispose();
});
