// test-tier: slow (fake-dispatch processes)
import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TempHome } from "../test-support/temp-home";
import { EARLY_END_MESSAGE, WatchdogService } from "./watchdog-service";

// A scripted fake dispatch: records argv of every `node retry`; the first call exits 75 (transient refusal), later ones 0.
const dir = mkdtempSync(join(tmpdir(), "wake-claim-"));
const FAKE = join(dir, "fake-dispatch.ts");
writeFileSync(FAKE, `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const a = process.argv.slice(2);
const home = process.env.HARNESS_ORCH_HOME ?? "";
if (a[0] === "node" && a[1] === "retry") {
  appendFileSync(home + "/wake.retries", JSON.stringify(a) + "\\n");
  const n = readFileSync(home + "/wake.retries", "utf8").split("\\n").filter(Boolean).length;
  process.exit(n === 1 ? 75 : 0);
}
if (a[0] === "node" && (a[1] === "tell" || a[1] === "update")) process.exit(0);
console.error("fake: unsupported " + a.join(" "));
process.exit(2);
`);
chmodSync(FAKE, 0o755);
let prev: string | undefined;
beforeAll(() => { prev = process.env["ORCH_DISPATCH"]; process.env["ORCH_DISPATCH"] = FAKE; });
afterAll(() => { if (prev === undefined) delete process.env["ORCH_DISPATCH"]; else process.env["ORCH_DISPATCH"] = prev; });

const T0 = Date.parse("2026-11-16T10:00:00Z");

test("early-end wake: first retry returns 75 and frees the claim, next due tick retries once, success dedups", async () => {
  const home = TempHome.create();
  const clock = { ms: T0 };
  const dog = new WatchdogService(home.path, { now: () => new Date(clock.ms), log: () => undefined, health: () => null, pidAlive: () => true, watchAlive: () => true });
  const node = { id: "a", status: "error", error: "ended early without handoff", attempts: [], next_retry_at: new Date(T0 - 1000).toISOString() };
  home.write("runs/r1/state.json", JSON.stringify({ run_id: "r1", status: "running", auto_dispatch: false, nodes: [node], edges: [], coordinator: { pane_id: "p0", unreachable: null } }));
  const tick = async (): Promise<void> => {
    dog.engine.evaluate("r1");
    await Promise.all([...dog.inflight, ...dog.engine.inflight]);
  };
  const retries = (): string[][] => (existsSync(home.resolve("wake.retries")) ? readFileSync(home.resolve("wake.retries"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
  const claims = (): string => join(home.path, "watchdog", "r1", "claims", "unverified-a@0");
  const expected = ["node", "retry", "r1", "a", "--auto", "--expected-attempt", "0", "--expected-status", "error", "--expected-state", "0.0:error:0:", "--early-end", "--wake", EARLY_END_MESSAGE];

  await tick();
  expect(retries()).toEqual([expected]);
  expect(existsSync(claims())).toBe(false); // rc 75 released the claim

  clock.ms += 1000;
  await tick();
  expect(retries()).toEqual([expected, expected]); // next eligible tick retries once
  expect(existsSync(claims())).toBe(true); // success keeps the claim

  await tick();
  await tick();
  expect(retries().length).toBe(2); // dedup
  home.dispose();
});
