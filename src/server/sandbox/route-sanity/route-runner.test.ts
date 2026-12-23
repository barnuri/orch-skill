import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RouteCandidate } from "../../../shared/route-sanity";
import { createPinnedRunner, opencodeStreamModel, rejectRoute } from "./route-runner";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "rr-run-"));
  dirs.push(d);
  return d;
};
const fake = (body: string) => {
  const f = join(tmp(), "bin.sh");
  writeFileSync(f, `#!/bin/sh\n${body}\n`);
  chmodSync(f, 0o755);
  return f;
};
const env = {
  ORCH_FREEHAND_CONTAINER: "1",
  LLM_HUB_V1_URL: "http://127.0.0.1:1/v1",
  PATH: "/usr/bin:/bin",
  SECRET_KEY: "x",
};
const hubCombo: RouteCandidate = {
  host: "local",
  route: "hub",
  provider: "groq",
  harness: "freehand",
  model: "m1",
  free: true,
  unavailableReason: null,
};
const ocCombo: RouteCandidate = {
  ...hubCombo,
  route: "native",
  harness: "opencode",
  provider: "opencode",
  model: "big-pickle",
};
const input = (combo: RouteCandidate, signal = new AbortController().signal) => ({
  combo,
  cwd: tmp(),
  prompt: "p",
  env: { HARNESS_ROUTE_PIN: combo.model, HARNESS_NO_FALLBACK: "1" },
  signal,
});

test("rejects unsupported, paid, remote and non-sandbox routes", () => {
  expect(rejectRoute({ ...hubCombo, harness: "kilo", route: "native" }, env)).toContain("unsupported");
  expect(rejectRoute({ ...hubCombo, free: false }, env)).toContain("free");
  expect(rejectRoute({ ...hubCombo, host: "win" }, env)).toContain("host");
  expect(rejectRoute(hubCombo, { ...env, ORCH_FREEHAND_CONTAINER: "0" })).toContain("sandbox host");
});

test("freehand via hub: actual model from hub telemetry, minimal env", async () => {
  const bin = fake('env > "$HOME/env.txt"; echo {}');
  let seenSid = "";
  const run = createPinnedRunner({
    env,
    binaries: { freehand: bin },
    hubSessionModel: async (_u, sid) => {
      seenSid = sid;
      return "groq/m1";
    },
  });
  const i = input(hubCombo);
  expect(await run(i)).toEqual({ actualModel: "groq/m1" });
  expect(seenSid.startsWith("rs-")).toBe(true);
  const dump = await Bun.file(join(i.cwd, "env.txt")).text();
  expect(dump).not.toContain("SECRET_KEY");
  expect(dump).toContain("HARNESS_NO_FALLBACK=1");
});

test("no hub telemetry means null model, never the requested one", async () => {
  const run = createPinnedRunner({ env, binaries: { freehand: fake("echo ok") }, hubSessionModel: async () => null });
  expect(await run(input(hubCombo))).toEqual({ actualModel: null });
});

test("opencode: model from the process event stream, single model only", async () => {
  const line = (m: string) => `echo '{"type":"step_start","part":{"providerID":"opencode","modelID":"${m}"}}'`;
  const ok = createPinnedRunner({ env, binaries: { opencode: fake(line("big-pickle")) } });
  expect(await ok(input(ocCombo))).toEqual({ actualModel: "opencode/big-pickle" });
  const mixed = createPinnedRunner({ env, binaries: { opencode: fake(`${line("a")}; ${line("b")}`) } });
  expect(await mixed(input(ocCombo))).toEqual({ actualModel: null });
  expect(opencodeStreamModel("prompt says modelID big-pickle")).toBeNull();
});

test("nonzero exit gives null; unsupported never spawns", async () => {
  const run = createPinnedRunner({ env, binaries: { opencode: fake("exit 3") }, spawn: undefined });
  expect(await run(input(ocCombo))).toBeNull();
  const never = createPinnedRunner({
    env,
    spawn: () => {
      throw new Error("spawned");
    },
  });
  expect(await never(input({ ...hubCombo, harness: "cline", route: "native" }))).toBeNull();
});

test("abort kills the process and output is bounded", async () => {
  const ac = new AbortController();
  const run = createPinnedRunner({ env, binaries: { opencode: fake("sleep 30") } });
  const t0 = Date.now();
  const p = run(input(ocCombo, ac.signal));
  setTimeout(() => ac.abort(), 100);
  expect(await p).toBeNull();
  expect(Date.now() - t0).toBeLessThan(5000);
  // A grandchild that keeps the pipe open (sh forks sleep) must not hang the reads, and must not survive.
  const pidFile = join(tmp(), "pid");
  const ac2 = new AbortController();
  const nested = createPinnedRunner({ env, binaries: { opencode: fake(`sleep 30 & echo $! > ${pidFile}; wait`) } });
  const t1 = Date.now();
  const p2 = nested(input(ocCombo, ac2.signal));
  for (let i = 0; i < 200 && !(await Bun.file(pidFile).text().catch(() => "")).includes("\n"); i++) await Bun.sleep(25);
  ac2.abort();
  expect(await p2).toBeNull();
  expect(Date.now() - t1).toBeLessThan(5000);
  const gpid = Number((await Bun.file(pidFile).text()).trim());
  await Bun.sleep(1500);
  expect(() => process.kill(gpid, 0)).toThrow(); // no orphan
  const big = createPinnedRunner({
    env,
    maxOutputBytes: 1000,
    binaries: { opencode: fake("yes xxxxxxxx | head -c 5000000") },
  });
  expect(await big(input(ocCombo))).toBeNull(); // flood: fail closed
});
