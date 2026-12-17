import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispatcherLogins, readSetupStates, recordLogin } from "./setup-status";

const probe = (out: string | null) => ({ run: async () => (out === null ? null : { code: 0, out }), now: () => Date.parse("2026-12-16T12:00:00Z") });
const noVolume = async () => null;

describe("setup status", () => {
  test("keys by presence, logins by record, minikube by status, no value leaks", async () => {
    const home = mkdtempSync(join(tmpdir(), "setup-"));
    const secrets = join(home, "secrets");
    mkdirSync(secrets);
    writeFileSync(join(secrets, "zai-api-key"), "SECRETVALUE123");
    recordLogin(home, "kiro", true);
    const states = await readSetupStates(home, probe("Stopped Stopped Stopped"), secrets, noVolume);
    const by = new Map(states.map((s) => [s.id, s]));
    expect(by.get("zai")?.status).toBe("ok");
    expect(by.get("nvidia")?.status).toBe("missing");
    expect(by.get("kiro")?.status).toBe("ok");
    expect(by.get("devin")?.status).toBe("missing");
    expect(by.get("minikube")?.status).toBe("missing");
    expect(JSON.stringify(states)).not.toContain("SECRETVALUE123");
    const up = await readSetupStates(home, probe("Running Running Running"), secrets, noVolume);
    expect(up.find((s) => s.id === "minikube")?.status).toBe("ok");
  });

  test("a login in the dispatcher volume is ok; no answer falls back to the ledger", async () => {
    const home = mkdtempSync(join(tmpdir(), "setup-"));
    const secrets = join(home, "secrets");
    mkdirSync(secrets);
    recordLogin(home, "kiro", true);
    const states = await readSetupStates(home, probe(null), secrets, async () => ({ copilot: true, cline: false }));
    const by = new Map(states.map((s) => [s.id, s]));
    expect(by.get("copilot")?.status).toBe("ok");
    expect(by.get("cline")?.status).toBe("missing");
    expect(by.get("kiro")?.status).toBe("ok");
    const down = await readSetupStates(home, probe(null), secrets, async () => null);
    expect(down.find((s) => s.id === "copilot")?.status).toBe("missing");
    expect(down.find((s) => s.id === "kiro")?.status).toBe("ok");
  });

  test("dispatcherLogins reads booleans and returns null on failure", async () => {
    const home = mkdtempSync(join(tmpdir(), "setup-"));
    expect(await dispatcherLogins(home)).toBeNull();
  });
});
