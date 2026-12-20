// test-tier: slow (real dispatch.ts processes: schedule, loop and watch engines on a temp home)
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join, resolve } from "node:path";

import { orchPaths } from "../files/paths";
import { digestToken } from "../http/auth";
import { TempHome } from "../test-support/temp-home";
import type { ServerContext } from "../types/server-context";
import { ChatAutomation, type Notifier, dispatchRunner } from "./automation";
import { ChatService } from "./service";
import type { AgentEvent, AgentSession, SessionFactory } from "./sessions/types";
import { FAKE_LOOP, PROFILES, cleanups, create, installHooks, setup } from "./automation-fixture";

installHooks();

describe("loops from a chat (the orch loop engine, results posted into the thread)", () => {
  function loopEnv(dir: string, extra: Record<string, string> = {}): void {
    process.env.ORCH_DISPATCH = FAKE_LOOP;
    process.env.FAKE_LOOP_DIR = dir;
    delete process.env.FAKE_LOOP_DONE_AT;
    delete process.env.FAKE_LOOP_FAIL;
    Object.assign(process.env, extra);
  }

  async function until(fn: () => boolean, ms = 25_000): Promise<void> {
    const end = Date.now() + ms;
    while (!fn()) {
      if (Date.now() > end) throw new Error("timed out");
      await Bun.sleep(150);
    }
  }

  test("stops at max iterations and posts each iteration with a quiet counter, then the end", async () => {
    const s = setup();
    loopEnv(s.home.path);
    const { id } = await s.auto.createLoop(s.chat.id, { label: "Poll", prompt: "check", every: 1, max: 2 });
    cleanups.push(() => void s.cli(["loop", "stop", id]));
    await until(() => s.auto.loopsOf(s.chat.id)[0]?.status === "done");
    await s.auto.poll();
    const blocks = s.messages().map((m) => ({ text: m.content, part: JSON.parse(m.parts as string)[1] }));
    expect(blocks.map((b) => b.part.counter)).toEqual(["iteration 1 of 2", "iteration 2 of 2", "2 iterations"]);
    expect(blocks[0]!.text).toContain("reply 1");
    expect(blocks[2]!.text).toBe("Loop ended: reached its maximum of iterations.");
    expect(blocks[0]!.part).toMatchObject({ kind: "loop", title: "Loop: Poll", level: "result" });
    expect(s.service.store.getChat(s.chat.id)?.unread).toBe(1);
    await s.auto.poll();
    expect(s.messages()).toHaveLength(3);
    expect(s.auto.loopLog(s.chat.id, id)[0]?.text).toContain("reply 2");
  }, 40_000);

  test("stops when the reply matches the regex", async () => {
    const s = setup();
    loopEnv(s.home.path, { FAKE_LOOP_DONE_AT: "2" });
    const { id } = await s.auto.createLoop(s.chat.id, { label: "Until", prompt: "check", every: 1, max: 9, until_regex: "DONE" });
    cleanups.push(() => void s.cli(["loop", "stop", id]));
    await until(() => s.auto.loopsOf(s.chat.id)[0]?.status === "done");
    expect(s.auto.loopsOf(s.chat.id)[0]).toMatchObject({ reason: "until", iteration: 2 });
    await s.auto.poll();
    expect(s.messages().at(-1)?.content).toBe("Loop ended: its stop condition was met.");
  }, 40_000);

  test("stops when the until command exits 0", async () => {
    const s = setup();
    loopEnv(s.home.path);
    const { id } = await s.auto.createLoop(s.chat.id, { label: "Cmd", prompt: "check", every: 1, max: 9, until_command: `test $(cat ${s.home.path}/count) -ge 2` });
    cleanups.push(() => void s.cli(["loop", "stop", id]));
    await until(() => s.auto.loopsOf(s.chat.id)[0]?.status === "done");
    expect(s.auto.loopsOf(s.chat.id)[0]?.reason).toBe("until");
  }, 40_000);

  test("the user's Stop ends it and says so", async () => {
    const s = setup();
    loopEnv(s.home.path);
    const { id } = await s.auto.createLoop(s.chat.id, { label: "Long", prompt: "check", every: 30, max: 0 });
    await until(() => (s.auto.loopsOf(s.chat.id)[0]?.iteration ?? 0) >= 1);
    await s.auto.stopLoop(s.chat.id, id);
    expect(s.auto.loopsOf(s.chat.id)[0]).toMatchObject({ status: "stopped" });
    await s.auto.poll();
    expect(s.messages().at(-1)?.content).toBe("Loop ended: you stopped it.");
    await expect(s.auto.stopLoop("chat-other", id)).rejects.toThrow(/unknown loop/);
  }, 40_000);

  test("three failures in a row end it as failed with an error notice", async () => {
    const s = setup();
    loopEnv(s.home.path, { FAKE_LOOP_FAIL: "1" });
    const { id } = await s.auto.createLoop(s.chat.id, { label: "Bad", prompt: "check", every: 1, max: 0 });
    cleanups.push(() => void s.cli(["loop", "stop", id]));
    await until(() => s.auto.loopsOf(s.chat.id)[0]?.status === "failed", 35_000);
    expect(s.auto.loopsOf(s.chat.id)[0]).toMatchObject({ reason: "failures", iteration: 3 });
    await s.auto.poll();
    const last = s.messages().at(-1)!;
    expect(last.status).toBe("error");
    expect(last.content).toContain("failed several times");
    expect(s.pushes.some((p) => p.category === "failures")).toBe(true);
  }, 50_000);
});

