import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSetupStates, recordLogin } from "./setup-status";

const probe = (out: string | null) => ({ run: async () => (out === null ? null : { code: 0, out }), now: () => Date.parse("2026-12-16T12:00:00Z") });

describe("setup status", () => {
  test("keys by presence, logins by record, minikube by status, no value leaks", async () => {
    const home = mkdtempSync(join(tmpdir(), "setup-"));
    const secrets = join(home, "secrets");
    mkdirSync(secrets);
    writeFileSync(join(secrets, "zai-api-key"), "SECRETVALUE123");
    recordLogin(home, "kiro", true);
    const states = await readSetupStates(home, probe("Stopped Stopped Stopped"), secrets);
    const by = new Map(states.map((s) => [s.id, s]));
    expect(by.get("zai")?.status).toBe("ok");
    expect(by.get("nvidia")?.status).toBe("missing");
    expect(by.get("kiro")?.status).toBe("ok");
    expect(by.get("devin")?.status).toBe("missing");
    expect(by.get("minikube")?.status).toBe("missing");
    expect(JSON.stringify(states)).not.toContain("SECRETVALUE123");
    const up = await readSetupStates(home, probe("Running Running Running"), secrets);
    expect(up.find((s) => s.id === "minikube")?.status).toBe("ok");
  });
});
