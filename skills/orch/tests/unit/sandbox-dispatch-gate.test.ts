import { expect, test } from "bun:test";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { autoCleanup, tempHome, fakeBin } from "../helpers/index.ts";
import { loadProfile } from "../../core/adapters/spawn.ts";

autoCleanup();

const mk = () => {
  const home = tempHome();
  const profiles: Record<string, any> = {
    free: { harness: "opencode", cost: "free", route: "hub", model: "llm-hub/free/auto" },
    paid: { harness: "opencode", cost: "subscription", model: "x" },
    nocost: { harness: "opencode", model: "x" },
    local: { harness: "opencode", cost: "free", route: "local", model: "x" },
    nobin: { harness: "aider", cost: "free", route: "hub", model: "x" },
  };
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "profiles.json"), JSON.stringify({ settings: {}, profiles }));
  const bin = fakeBin({ opencode: "exit 0" });
  return { home, bin };
};
const env = (bin: string, sandbox: boolean) => ({ PATH: `${bin}:/usr/bin:/bin`, ORCH_USE: "any", ...(sandbox ? { ORCH_SANDBOX: "1" } : {}) });

test("sandbox refuses paid, unknown-cost, local and unavailable routes at load (every node and retry)", async () => {
  const { home, bin } = mk();
  for (const n of ["paid", "nocost", "local", "nobin"]) {
    for (let attempt = 0; attempt < 2; attempt++) expect([n, (await loadProfile(home, n, env(bin, true))).ok]).toEqual([n, false]);
  }
  expect((await loadProfile(home, "free", env(bin, true))).ok).toBe(true);
});

test("without the sandbox flag an explicit outside profile is not overridden", async () => {
  const { home, bin } = mk();
  expect((await loadProfile(home, "paid", env(bin, false))).ok).toBe(true);
  expect((await loadProfile(home, "local", env(bin, false))).ok).toBe(true);
});
