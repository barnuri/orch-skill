import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildServiceXml } from "./winsw.ts";
import { grantRestart, hasRestartRight, parseWhoamiSid, readStatus, restartAce, revokeRestart, runCycle, runLoop, verifiedRecently, writeStatus } from "./deploy-service.ts";
import type { CycleStatus } from "./deploy-service.ts";

const SID = "S-1-5-21-1-2-3-1001";
const SDDL = "D:(A;;CCLCSWRPWPDTLOCRRC;;;SY)(A;;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;BA)S:(AU;FA;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;WD)";
const now = new Date("2026-12-21T10:00:00Z");
const ok = (over: Partial<Parameters<typeof runCycle>[0]> = {}) => runCycle({ deploy: () => ({ code: 0, out: "deployed abc" }), recorded: () => "abc", bootHead: async () => "abc", now: () => now, ...over });

describe("restart grant", () => {
  test("adds the start/stop/query ACE first, keeps the SACL", () => {
    const g = grantRestart(SDDL, SID);
    expect(g.startsWith(`D:${restartAce(SID)}(A;;CCLC`)).toBe(true);
    expect(g.endsWith("S:(AU;FA;CCDCLCSWRPWPDTLOCRSDRCWDWO;;;WD)")).toBe(true);
    expect(hasRestartRight(g, SID)).toBe(true);
  });
  test("is idempotent and revocable", () => {
    const g = grantRestart(SDDL, SID);
    expect(grantRestart(g, SID)).toBe(g);
    expect(revokeRestart(g, SID)).toBe(SDDL);
  });
  test("grants no write, delete or config rights", () => {
    expect(restartAce(SID)).not.toMatch(/WD|WO|DC|SD|CC/);
  });
  test("rejects a descriptor with no DACL", () => expect(() => grantRestart("S:(AU;;;;;WD)", SID)).toThrow());
  test("reads the SID from whoami csv", () => expect(parseWhoamiSid(`"PC\\bar","${SID}"\r\n`)).toBe(SID));
});

describe("deploy service xml", () => {
  test("runs the cycle loop as the user, not LocalSystem", () => {
    const xml = buildServiceXml({ id: "orch-deploy", bun: "C:\\bun.exe", dispatch: "E:\\r\\scripts\\deploy-service.ts", scriptArgs: "run --minutes 10", workingDirectory: "E:\\r", logDirectory: "C:\\l", env: {}, account: { domain: "PC", user: "Bar" } });
    expect(xml).toContain('<arguments>"E:\\r\\scripts\\deploy-service.ts" run --minutes 10</arguments>');
    expect(xml).toContain("<user>Bar</user>");
    expect(xml).not.toMatch(/LocalSystem/);
  });
  test("the orch service xml is unchanged by default", () => {
    expect(buildServiceXml({ id: "orch", bun: "b", dispatch: "d", workingDirectory: "w", logDirectory: "l", env: {} })).toContain('<arguments>"d" serve</arguments>');
  });
});

describe("cycle", () => {
  test("passes when exit 0 and boot head equals the recorded sha", async () => expect((await ok()).ok).toBe(true));
  test("propagates a failing exit code", async () => {
    const s = await ok({ deploy: () => ({ code: 1, out: "deploy failed: x" }) });
    expect(s).toMatchObject({ ok: false, exit: 1 });
    expect(s.reason).toContain("deploy failed: x");
  });
  test("a zero exit with another boot head fails", async () => {
    const s = await ok({ bootHead: async () => "old" });
    expect(s).toMatchObject({ ok: false, exit: 1 });
    expect(s.reason).toContain("old");
  });
  test("an unreachable server fails", async () => expect((await ok({ bootHead: async () => null })).ok).toBe(false));
});

describe("status and loop", () => {
  test("status round trips and verification expires", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ds-"));
    const s: CycleStatus = { at: now.toISOString(), ok: true, exit: 0, reason: "", sha: "a", head: "a" };
    expect(readStatus(dir)).toBeNull();
    writeStatus(dir, s);
    expect(readStatus(dir)).toEqual(s);
    expect(verifiedRecently(s, new Date(now.getTime() + 19 * 60_000))).toBe(true);
    expect(verifiedRecently(s, new Date(now.getTime() + 21 * 60_000))).toBe(false);
    expect(verifiedRecently({ ...s, ok: false }, now)).toBe(false);
    expect(verifiedRecently(null, now)).toBe(false);
  });
  test("the loop runs until stop and sleeps about the interval", async () => {
    let n = 0;
    const waits: number[] = [];
    await runLoop(async () => (n++, await ok()), () => {}, 10, async (ms) => void waits.push(ms), () => n >= 3);
    expect(n).toBe(3);
    expect(waits.every((w) => w > 599_000 && w <= 600_000)).toBe(true);
  });
});
