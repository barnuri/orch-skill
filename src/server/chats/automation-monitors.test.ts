// test-tier: slow (real dispatch.ts processes: schedule, loop and watch engines on a temp home)
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";

import { orchPaths } from "../files/paths";
import { digestToken } from "../http/auth";
import { TempHome } from "../test-support/temp-home";
import type { ServerContext } from "../types/server-context";
import { ChatAutomation, type Notifier, dispatchRunner, monitorCommand } from "./automation";
import { ChatService } from "./service";
import type { AgentEvent, AgentSession, SessionFactory } from "./sessions/types";
import { FAKE_LOOP, PROFILES, cleanups, create, installHooks, setup } from "./automation-fixture";

installHooks();

describe("monitors from a chat (the orch watch engine)", () => {
  async function until(fn: () => boolean, ms = 60_000): Promise<void> {
    const end = Date.now() + ms;
    while (!fn()) {
      if (Date.now() > end) throw new Error("timed out");
      await Bun.sleep(150);
    }
  }
  const stopAll = (s: ReturnType<typeof setup>) => cleanups.push(async () => { for (const m of s.auto.monitorsOf(s.chat.id)) await s.cli(["watch", "stop", m.id]); });

  test("a file change posts a short message, pushes, and `once` stops the monitor", async () => {
    const s = setup();
    stopAll(s);
    const file = join(s.home.path, "watched.txt");
    writeFileSync(file, "one");
    const { id } = await s.auto.createMonitor(s.chat.id, { name: "Notes", spec: { type: "file", target: file }, every: 1, once: true });
    await Bun.sleep(1800);
    await s.auto.poll();
    expect(s.messages()).toHaveLength(0);
    writeFileSync(file, "two");
    await until(() => (s.auto.monitorsOf(s.chat.id)[0]?.events ?? 0) >= 1);
    await s.auto.poll();
    const msg = s.messages()[0]!;
    expect(msg.content).toContain(`${file} changed`);
    expect(JSON.parse(msg.parts as string)[1]).toMatchObject({ kind: "monitor", level: "result", title: "Monitor: Notes" });
    expect(s.pushes.some((p) => p.category === "schedules" && p.body.includes("Notes"))).toBe(true);
    await until(() => s.auto.monitorsOf(s.chat.id)[0]?.status === "stopped");
    await s.auto.poll();
    expect(s.messages().at(-1)?.content).toMatch(/Monitor stopped after its first trigger/);
    expect(s.auto.monitorLog(s.chat.id, id)[0]?.status).toBeDefined();
  }, 40_000);

  test("a command's exit code change triggers; a follow-up prompt runs in the chat", async () => {
    const s = setup();
    stopAll(s);
    const flag = join(s.home.path, "flag");
    await s.auto.createMonitor(s.chat.id, { name: "Flag", spec: { type: "command", target: `test -f ${flag}`, condition: "exit" }, every: 1, then: { mode: "act", prompt: "Tell me what to do next" } });
    await Bun.sleep(1800);
    writeFileSync(flag, "x");
    await until(() => (s.auto.monitorsOf(s.chat.id)[0]?.events ?? 0) >= 1);
    await s.auto.poll();
    await s.service.settledAll(s.chat.id);
    const texts = s.messages().map((m) => m.content);
    expect(texts[0]).toContain("exit 0");
    expect(texts.some((t) => t.startsWith('Monitor "Flag" triggered.\n\nTell me what to do next'))).toBe(true);
    expect(s.plan.prompts.some((p) => p.includes("Tell me what to do next"))).toBe(true);
  }, 40_000);

  test("a URL status change triggers, against a local test server", async () => {
    const s = setup();
    stopAll(s);
    let status = 200;
    const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("hi", { status }) });
    cleanups.push(() => void srv.stop(true));
    await s.auto.createMonitor(s.chat.id, { name: "Site", spec: { type: "url", target: `http://127.0.0.1:${srv.port}/`, condition: "status" }, every: 1 });
    await Bun.sleep(1800);
    status = 503;
    await until(() => (s.auto.monitorsOf(s.chat.id)[0]?.events ?? 0) >= 1);
    await s.auto.poll();
    expect(s.messages()[0]?.content).toContain("HTTP 503");
  }, 40_000);

  test("URL polls without curl report redirects without following them and checksum the original response body", async () => {
    const bin = setup().home.path;
    symlinkSync(Bun.which("cksum")!, join(bin, "cksum"));
    const paths: string[] = [];
    const srv = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
      const path = new URL(req.url).pathname;
      paths.push(path);
      if (path === "/other") return new Response("other");
      return new Response("hello", { status: 302, headers: { Location: "/other" } });
    } });
    cleanups.push(() => void srv.stop(true));
    const target = `http://127.0.0.1:${srv.port}/site?q=it's&limit=1`;
    async function poll(condition: string) {
      const { cmd } = monitorCommand({ type: "url", target, condition }, "");
      const proc = Bun.spawn([Bun.which("sh")!, "-c", cmd], { env: { ...process.env, PATH: bin }, stdout: "pipe" });
      const out = await new Response(proc.stdout).text();
      expect(await proc.exited).toBe(0);
      return out.trim();
    }
    expect(await poll("status")).toBe("HTTP 302");
    expect(await poll("text")).toBe("3287646509 5"); // POSIX cksum of "hello"
    expect(paths).toEqual(["/site", "/site"]);
  });

  test("a regex on a command's output triggers; a streamed command posts its matching lines", async () => {
    const s = setup();
    stopAll(s);
    await s.auto.createMonitor(s.chat.id, { name: "Stream", spec: { type: "stream", target: "printf 'fine\\nERROR disk full\\n'; sleep 30", pattern: "ERROR" } });
    await until(() => (s.auto.monitorsOf(s.chat.id)[0]?.events ?? 0) >= 1);
    await s.auto.poll();
    expect(s.messages()[0]?.content).toContain("ERROR disk full");
  }, 40_000);

  test("20 active monitors per chat is the limit", async () => {
    const s = setup();
    stopAll(s);
    const made: string[] = [];
    for (let i = 0; i < 20; i++) made.push((await s.auto.createMonitor(s.chat.id, { name: `m${i}`, spec: { type: "stream", target: "sleep 120" } })).id);
    await expect(s.auto.createMonitor(s.chat.id, { name: "one too many", spec: { type: "stream", target: "sleep 120" } })).rejects.toThrow(/limit 20/);
    for (const id of made) await s.cli(["watch", "stop", id]);
  }, 60_000);

  test("monitors below the minimum interval are raised to it, and a URL monitor under 60 s is refused by the engine", async () => {
    const s = setup();
    stopAll(s);
    const saveEvery = process.env.ORCH_EVERY_MIN_SECS;
    delete process.env.ORCH_EVERY_MIN_SECS;
    try {
      const { id } = await s.auto.createMonitor(s.chat.id, { name: "Fast", spec: { type: "command", target: "true" }, every: 2 });
      expect(s.auto.monitorsOf(s.chat.id).find((m) => m.id === id)?.interval).toBe(10);
      const url = await s.auto.createMonitor(s.chat.id, { name: "Url", spec: { type: "url", target: "http://127.0.0.1:9/" }, every: 5 });
      expect(s.auto.monitorsOf(s.chat.id).find((m) => m.id === url.id)?.interval).toBe(60);
    } finally {
      if (saveEvery !== undefined) process.env.ORCH_EVERY_MIN_SECS = saveEvery;
    }
  }, 30_000);

  test("pause stops it and resume starts an equal one that replaces it in the list", async () => {
    const s = setup();
    stopAll(s);
    const { id } = await s.auto.createMonitor(s.chat.id, { name: "P", spec: { type: "stream", target: "sleep 60" } });
    await s.auto.stopMonitor(s.chat.id, id);
    expect(s.auto.monitorsOf(s.chat.id)[0]).toMatchObject({ id, status: "stopped" });
    const resumed = await s.auto.resumeMonitor(s.chat.id, id);
    const list = s.auto.monitorsOf(s.chat.id);
    expect(list.map((m) => m.id)).toEqual([resumed.id]);
    expect(list[0]?.status).toBe("running");
  }, 30_000);

  test("run-now checks once and posts what it saw", async () => {
    const s = setup();
    stopAll(s);
    const { id } = await s.auto.createMonitor(s.chat.id, { name: "Now", spec: { type: "command", target: "echo hello-there", condition: "regex", pattern: "hello" }, every: 60 });
    await s.auto.checkNow(s.chat.id, id);
    expect(s.messages().at(-1)?.content).toBe("Checked now: hello-there");
  }, 30_000);

  test("URL safety: only http and https, no metadata or link-local, no credentials", async () => {
    const s = setup();
    for (const target of ["file:///etc/passwd", "http://169.254.169.254/latest/meta-data/", "http://[fe80::1]/", "https://u:p@example.com/"]) {
      await expect(s.auto.createMonitor(s.chat.id, { name: "bad", spec: { type: "url", target } })).rejects.toThrow(/http and https|blocked|user name/);
    }
    s.home.write("profiles.json", JSON.stringify({ ...PROFILES, settings: { monitor_allow_link_local: true } }));
    expect(await s.auto.monitorProblem({ type: "url", target: "http://169.254.169.254/" })).toBeNull();
    expect(await s.auto.monitorProblem({ type: "command", target: "x", condition: "regex", pattern: "(" })).toMatch(/regular expression/);
  });
});

