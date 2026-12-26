import { test, expect } from "bun:test";
import { delimiter, join } from "node:path";
import { orch, orchSpawn, seedHome, fakeBin, listFiles, readJson, readText, runState, autoCleanup, pidAlive, waitUntil } from "../helpers";
import { listHomeProcs } from "../lib/reap.ts";
autoCleanup();

test("schedule mute and unmute set the flag, list shows it", () => {
  const home = seedHome();
  const o = orch(home);
  const id = o("schedule", "add", "--name", "quiet", "--cron", "0 9 * * *", "--command", "echo x").out.trim();
  const file = join(home, "schedules", id, "schedule.json");
  expect(readJson(file).muted).toBe(false);
  expect(o("schedule", "mute", id).out).toContain(`${id}: muted`);
  expect(readJson(file).muted).toBe(true);
  expect(o("schedule", "list").out).toContain("muted");
  expect(JSON.parse(o("schedule", "list", "--json").out)[0].muted).toBe(true);
  expect(o("schedule", "unmute", id).out).toContain(`${id}: unmuted`);
  expect(readJson(file).muted).toBe(false);
  expect(o("schedule", "mute", "sch-nope").rc).toBe(2);
});

test("a run and a job started under ORCH_MUTED carry the flag", () => {
  const home = seedHome();
  const o = orch(home);
  const plain = o("run", "start", "plain").out.trim();
  expect(runState(home, plain).muted).toBeUndefined();
  const muted = o.env({ ORCH_MUTED: "1" }, "run", "start", "quiet run").out.trim();
  expect(runState(home, muted).muted).toBe(true);
});

test("a muted prompt schedule starts its job with ORCH_MUTED and a muted marker", async () => {
  const home = seedHome();
  const sh = fakeBin({ claude: `#!/usr/bin/env bun
console.log("ORCH_MUTED=" + (process.env.ORCH_MUTED ?? "unset"));` });
  const o = orch(home, { PATH: [sh, process.env.PATH].join(delimiter), ORCH_BIN_DIRS: sh, ORCH_HERDR: "0" });
  const id = o("schedule", "add", "--name", "q", "--cron", "0 9 * * *", "--prompt", "hi", "--profile", "claude-default").out.trim();
  const file = join(home, "schedules", id, "schedule.json");
  const startJob = (action: "mute" | "unmute"): string => {
    expect(o("schedule", action, id).rc).toBe(0);
    expect(o("schedule", "run", id).rc).toBe(0);
    const ref = readJson<{ runs: { ref: string }[] }>(file).runs[0]?.ref ?? "";
    expect(ref).toMatch(/^\S+$/);
    return ref;
  };
  try {
    const muted = startJob("mute");
    expect(readText(join(home, "jobs", muted, "muted")).trim()).toBe("1");
    const unmuted = startJob("unmute");
    expect(unmuted).not.toBe(muted);
    expect(readText(join(home, "jobs", unmuted, "muted"))).toBe("");

    for (const ref of [muted, unmuted]) {
      const dir = join(home, "jobs", ref);
      const pid = readText(join(dir, "pid")).trim();
      expect(pid).toMatch(/^[1-9]\d*$/);
      const result = o("wait", ref, "--timeout", "30", "--interval", "0.1");
      expect(result.rc, result.all).toBe(0);
      expect(result.out.trim()).toBe("done exit=0");
      expect(await waitUntil(() => !pidAlive(Number(pid)), 10), `job ${ref}, pid ${pid}`).toBe(true);
      expect(readText(join(dir, "log"))).toContain(ref === muted ? "ORCH_MUTED=1\n" : "ORCH_MUTED=unset\n");
    }
  } catch (error) {
    // A launch can fail before startJob returns a ref. Only this fixture writes jobs in this home.
    try {
      const jobs = join(home, "jobs");
      const drainSeconds = 30;
      const drained = await waitUntil(() => {
        const finished = listFiles(jobs).every((ref) => readText(join(jobs, ref, "exit_code")).trim() !== "");
        return finished && !listHomeProcs().some((proc) => proc.home === home);
      }, drainSeconds);
      if (!drained) { console.warn(`Fake jobs in ${home} did not exit within ${drainSeconds} seconds.`); }
    } catch (drainError) {
      console.warn(`Could not check fake jobs in ${home}.`, drainError);
    }
    throw error;
  }
});

test("msg send skips the Herdr notification for a muted run", async () => {
  const home = seedHome();
  const log = join(home, "herdr.log");
  const bin = fakeBin({ herdr: `echo "$@" >> "${log}"` });
  const o = orchSpawn(home, { PATH: `${bin}:${process.env.PATH}`, HERDR_ENV: "1" });
  const plain = (await o("run", "start", "plain")).out.trim();
  const muted = (await o.env({ ORCH_MUTED: "1" }, "run", "start", "quiet")).out.trim();
  expect((await o("msg", "send", plain, "--to", "orch", "hello")).rc).toBe(0);
  const notification = readText(log);
  expect(notification).toContain("notification show");
  expect(notification).toContain(`⚪ 💬 ${plain}: orch → orch`);
  const before = readText(log);
  expect((await o("msg", "send", muted, "--to", "orch", "hello")).rc).toBe(0);
  expect(readText(log)).toBe(before);
}, 30000);
