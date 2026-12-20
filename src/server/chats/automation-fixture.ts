// shared fixture for the automation test files
import { afterAll, afterEach, beforeAll } from "bun:test";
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

export const FAKE_LOOP = resolve(import.meta.dir, "testing/fake-loop-dispatch.ts");
export const PROFILES = { models: { "m-a": { slug: "alpha", harnesses: ["claude"] } }, profiles: { main: { harness: "claude", model: "m-a" } } };

class FakeSession implements AgentSession {
  readonly persistent = true;
  sessionId: string | null = "fake-session";
  constructor(private readonly plan: Plan) {}
  async start(): Promise<void> {}
  async stop(): Promise<void> {}
  async dispose(): Promise<void> {}
  async *send(prompt: string): AsyncIterable<AgentEvent> {
    this.plan.prompts.push(prompt);
    this.plan.sessions += 1;
    while (this.plan.gate !== null) {
      await this.plan.gate;
    }
    if (this.plan.fail) {
      yield { type: "error", message: "model unavailable" };
      return;
    }
    yield { type: "text-delta", text: `answer to: ${prompt.split("\n")[0]}` };
    yield { type: "done", session_id: this.sessionId };
  }
}

interface Plan { prompts: string[]; sessions: number; fail: boolean; gate: Promise<void> | null }

export const cleanups: Array<() => Promise<void> | void> = [];
export function installHooks(): void {
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});
const saved = { dispatch: process.env.ORCH_DISPATCH, every: process.env.ORCH_EVERY_MIN_SECS, loop: process.env.FAKE_LOOP_DIR, done: process.env.FAKE_LOOP_DONE_AT, fail: process.env.FAKE_LOOP_FAIL };
beforeAll(() => {
  process.env.ORCH_EVERY_MIN_SECS = "1";
  process.env.ORCH_HERDR = "0";
});
afterAll(() => {
  for (const [k, v] of Object.entries({ ORCH_DISPATCH: saved.dispatch, ORCH_EVERY_MIN_SECS: saved.every, FAKE_LOOP_DIR: saved.loop, FAKE_LOOP_DONE_AT: saved.done, FAKE_LOOP_FAIL: saved.fail })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
}

export function setup(opts: { fail?: boolean } = {}) {
  const home = TempHome.create();
  home.write("profiles.json", JSON.stringify(PROFILES));
  const plan: Plan = { prompts: [], sessions: 0, fail: opts.fail === true, gate: null };
  const factory: SessionFactory = () => new FakeSession(plan);
  const ctx: ServerContext = { paths: orchPaths(home.path), bindHost: "127.0.0.1", hostname: hostname(), tokenDigest: digestToken("t"), requireToken: true, requireRemoteToken: true, harnesses: ["claude"], outcomes: [] };
  const service = new ChatService(ctx, { factory });
  cleanups.push(() => service.dispose());
  const pushes: Array<{ category: string; body: string; tag: string }> = [];
  const notify: Notifier = async (category, input) => void pushes.push({ category, body: input.body, tag: input.tag });
  let nowMs = Date.now();
  const clock = { set: (ms: number) => (nowMs = ms), get: () => nowMs };
  const auto = new ChatAutomation(service, { home: home.path, now: () => nowMs, notify, pollMs: 5 });
  const chat = service.createChat({ title: "Daily", harness: "claude", profile: "main", cwd: null });
  const cli = dispatchRunner(home.path);
  const schedule = (id: string) => JSON.parse(readFileSync(join(home.path, "schedules", id, "schedule.json"), "utf8"));
  const messages = () => service.store.listMessages(chat.id, { limit: 100 }).items.slice().reverse();
  return { home, plan, service, auto, chat, cli, pushes, clock, schedule, messages };
}

export const create = (s: ReturnType<typeof setup>, over: Record<string, unknown> = {}) =>
  s.auto.createSchedule(s.chat.id, { name: "Morning news", prompt: "Summarise the news", cron: "0 9 * * *", timezone: "UTC", ...over } as never);
