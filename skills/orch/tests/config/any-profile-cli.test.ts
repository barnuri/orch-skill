import { test, expect } from "bun:test";
import { join } from "node:path";
import { seedHome, editJson, writeJson, fakeBin, runCmd, CLI_TS, autoCleanup } from "../helpers";
autoCleanup();

function home() {
  const h = seedHome();
  editJson(join(h, "profiles.json"), (p) => {
    p.settings.default_profile = "paid";
    p.settings.disabled_harnesses = [];
    p.models = { m: { slug: "sonnet", harnesses: ["claude"] }, m2: { slug: "haiku", harnesses: ["claude"] }, m3: { slug: "opus", harnesses: ["claude"] } };
    p.profiles = {
      paid: { harness: "claude", model: "m", cost: "metered", quality: "best", usage: ["runs"] },
      free1: { harness: "claude", model: "m2", cost: "free", usage: ["runs"] },
      free2: { harness: "claude", model: "m3", cost: "free", quality: "best", usage: ["runs"] },
    };
  });
  writeJson(join(h, "usage-snapshot.json"), {
    api: { type: "subscription" },
    captured_at: new Date().toISOString(),
    rate_limits: { five_hour: { used_percentage: 10 } },
  });
  return h;
}

const claudeBin = fakeBin({ claude: "exit 1" });
const run = (h: string, args: string[], stdin?: string) => {
  const env = args[1] === "pick"
    ? { PATH: claudeBin, ORCH_BIN_DIRS: claudeBin, CLAUDE_USAGE_SNAPSHOT: join(h, "usage-snapshot.json") }
    : undefined;
  return runCmd(["bun", CLI_TS, ...args], { home: h, env, stdin, spawn: true });
};
const name = (o: string) => /^profile=(.*)$/m.exec(o)?.[1];

test("role picks and shows role line; cheapest avoids paid", () => {
  const h = home();
  const r = run(h, ["profile", "pick", "do it", "--role", "any-profile-cheapest"]);
  expect(r.rc).toBe(0);
  expect(["free1", "free2"]).toContain(name(r.out));
  expect(r.out).toContain("role=any-profile-cheapest");
  expect(name(run(h, ["profile", "pick", "do it", "--role", "any-profile"]).out)).toBe("free2"); // quality ties with paid, cost breaks the tie
});
test("free-only, exclude, sandbox never pay", () => {
  const h = home();
  expect(name(run(h, ["profile", "pick", "x", "--role", "any-profile", "--policy", "free-only"]).out)).toBe("free2");
  expect(name(run(h, ["profile", "pick", "x", "--role", "any-profile", "--sandbox", "--exclude", "free2"]).out)).toBe("free1");
  expect(run(h, ["profile", "pick", "x", "--role", "any-profile", "--sandbox", "--exclude", "free1,free2"]).rc).toBe(2);
  expect(run(h, ["profile", "pick", "x", "--role", "bogus"]).rc).toBe(2);
});
test("legacy output unchanged without role", () => {
  const h = home();
  const r = run(h, ["profile", "pick", "x"]);
  expect(r.rc).toBe(0);
  expect(r.out).not.toContain("role=");
});
test("route is pure stdin JSON", () => {
  const h = home();
  const c = (n: string, cost: string) => ({ name: n, harness: "h", model: n, enabled: true, quality: "best", speed: "fast", cost, quota: { kind: "ok", usedPct: 1 } });
  const req = { mode: "any-profile", sandbox: true, candidates: [c("paid", "metered"), c("fr", "free"), { ...c("loc", "free"), harness: "ollama" }] };
  const r = run(h, ["profile", "route"], JSON.stringify(req));
  expect(r.rc).toBe(0);
  expect(JSON.parse(r.out).next).toEqual({ action: "dispatch", profile: "fr", route: "h/fr", verified: true });
  expect(run(h, ["profile", "route"], JSON.stringify({ ...req, command: "x" })).rc).toBe(2);
  expect(run(h, ["profile", "route"], "nope").rc).toBe(2);
  const pinned = JSON.parse(run(h, ["profile", "route"], JSON.stringify({ ...req, sandbox: false, explicitProfile: "paid" })).out);
  expect(pinned.next.profile).toBe("paid");
});
