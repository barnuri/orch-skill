import { test, expect } from "bun:test";
import { join } from "node:path";
import { existsSync, writeFileSync, renameSync } from "node:fs";
import { orch, seedHome, tempDir, fakeBin, readJson, readText, editJson, runState, waitUntil, pidAlive, autoCleanup } from "../helpers";
import { homeOfPid, stillSameCommand } from "../../core/ghosts";
autoCleanup();

const setup = (shims: Record<string, string>, env: Record<string, string> = {}) => {
  const home = seedHome();
  const bin = fakeBin(shims);
  const o = orch(home, { PATH: `${bin}:${process.env.PATH}`, ORCH_EVERY_MIN_SECS: "1", ...env });
  const loopState = (id: string) => readJson(join(home, "loops", id, "state.json"));
  const watchState = (id: string) => readJson(join(home, "watches", id, "state.json"));
  const ws = (id: string) => `${watchState(id).status} ${watchState(id).reason ?? ""}`;
  return { home, bin, o, loopState, watchState, ws };
};
const until = (f: () => boolean, s = 60) => waitUntil(() => { try { return f(); } catch { return false; } }, s);
const TICK = `echo "tick"\n[ -n "\${STOP_LOOP:-}" ] && echo STOP > "$ORCH_LOOP_CONTROL"\nexit 0`;

test("watch lifecycle: TERM, dead, reused pid, restarts", async () => {
  const { home, o, watchState, ws } = setup({ claude: 'echo "ok"' });
  const watches = new Set<string>();
  const runners = new Set<number>();
  const ownsRunner = (id: string, pid: number): boolean =>
    Number.isInteger(pid) && pid > 0 && homeOfPid(pid) === home && stillSameCommand(pid)?.endsWith(`watch __run ${id}`) === true;
  const start = (name: string, cmd = "echo hi"): string => {
    const result = o("watch", "start", "--name", name, "--every", "10s", cmd);
    expect(result.rc).toBe(0);
    const id = result.out.trim();
    watches.add(id);
    runners.add(watchState(id).pid);
    return id;
  };
  const signal = (id: string, sig: "SIGTERM" | "SIGKILL"): number => {
    const pid: number = watchState(id).pid;
    expect(ownsRunner(id, pid)).toBe(true);
    process.kill(sig === "SIGKILL" ? -pid : pid, sig);
    return pid;
  };

  try {
    const sig = start("sig");
    await until(() => readText(join(home, "watches", sig, "events.jsonl")).length > 0, 20);
    signal(sig, "SIGTERM");
    await until(() => watchState(sig).status === "stopped", 20);
    expect(ws(sig)).toBe("stopped signal TERM");
    const killed = start("killed");
    const wpid = signal(killed, "SIGKILL");
    expect(await until(() => !pidAlive(wpid), 10)).toBe(true);
    expect(ws(killed)).toMatch(/^running/);
    expect(o("watch", "list").out).toContain(`${killed}\tdead`);
    expect(ws(killed)).toMatch(/^dead process \d+ gone/);
    expect(readText(join(home, "watches", killed, "events.jsonl")).trim().split("\n").pop()).toMatch(/"kind":"lifecycle"/);
    expect(o("active", "--json").out).not.toContain(killed);
    const other = Bun.spawn(["sleep", "300"]);
    try {
      const reused = start("reused");
      const pid = signal(reused, "SIGKILL");
      expect(await until(() => !pidAlive(pid), 10)).toBe(true);
      editJson(join(home, "watches", reused, "state.json"), (s) => { s.pid = other.pid; });
      expect(o("active", "--json").out).not.toContain(reused);
      expect(ws(reused)).toMatch(/^dead pid \d+ now belongs to another process$/);
      const reused2 = start("reused2");
      const pid2 = signal(reused2, "SIGKILL");
      expect(await until(() => !pidAlive(pid2), 10)).toBe(true);
      editJson(join(home, "watches", reused2, "state.json"), (s) => { s.pid = other.pid; });
      o("watch", "stop", reused2);
      expect(pidAlive(other.pid)).toBe(true);
    } finally {
      other.kill();
      await other.exited;
    }
    const liveRun = o("run", "start", "live").out.trim(), overRun = o("run", "start", "over").out.trim();
    const wLive = start("live", `echo ${liveRun}`);
    const wOver = start("over", `echo ${overRun}`);
    const wUser = start("user");
    await until(() => [wLive, wOver, wUser].every((x) => readText(join(home, "watches", x, "events.jsonl")).length > 0), 30);
    o("watch", "stop", wUser); o("run", "finish", overRun);
    const oldPid = watchState(wLive).pid;
    const pids = [wLive, wOver].map((id) => signal(id, "SIGKILL"));
    for (const pid of pids) { expect(await until(() => !pidAlive(pid), 10)).toBe(true); }
    o("sync", "--no-serve");
    const np = watchState(wLive).pid;
    expect(ws(wLive)).toMatch(/^running/);
    expect(np).not.toBe(oldPid); expect(pidAlive(np)).toBe(true);
    expect(readText(join(home, "watches", wLive, "events.jsonl"))).toMatch(/restarted \(was dead: process \d+ gone/);
    expect(o("watch", "list").out).toContain(`${wLive}\trunning`);
    expect(ws(wOver)).toMatch(/^dead /);
    expect(ws(wUser)).toBe("stopped stopped");
  } finally {
    // Sync can restart any eligible watch. Stop by ID so the CLI checks ownership before signalling.
    for (const id of watches) {
      const { status, pid } = watchState(id);
      if (status !== "running") { continue; }
      if (ownsRunner(id, pid)) { runners.add(pid); }
      o("watch", "stop", id);
    }
    expect(await waitUntil(() => [...runners].every((pid) => !pidAlive(pid)), 10)).toBe(true);
  }
}, 240000);
