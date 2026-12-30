import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TASK_TEST_REPO } from "../../../shared/task-test";
import { NoTaskTestError, TaskTestBusyError, TaskTests, type Forward } from "./task-tests";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function make(forward: Forward): TaskTests {
  const home = mkdtempSync(join(tmpdir(), "task-tests-"));
  dirs.push(home);
  return new TaskTests({ home, forward, pollMs: 1, timeoutMs: 200 });
}

const created = (): Response => Response.json({ id: "t1", issue_url: "u" }, { status: 201 });

describe("task test", () => {
  test("pins the model in the issue body and records the pull request", async () => {
    const calls: unknown[] = [];
    const tests = make(async (method, path, body) => {
      calls.push({ method, path, body });
      return method === "POST" ? created() : Response.json({ state: "pr-open", pr_url: "https://github.com/x/y/pull/1", reason: null });
    });
    expect(tests.start("groq").status).toBe("running");
    await tests.idle();
    const record = tests.get("groq");
    expect(record).toMatchObject({ status: "pr_opened", prUrl: "https://github.com/x/y/pull/1", model: "groq/openai/gpt-oss-120b" });
    const post = calls[0] as { body: { repo: string; body: string } };
    expect(post.body.repo).toBe(TASK_TEST_REPO);
    expect(post.body.body).toContain("sandbox-model: groq/openai/gpt-oss-120b");
  });

  test("records the failure reason of the task", async () => {
    const tests = make(async (method) => (method === "POST" ? created() : Response.json({ state: "failed", pr_url: null, reason: "HTTP 429 TPM" })));
    tests.start("gemini");
    await tests.idle();
    expect(tests.get("gemini")).toMatchObject({ status: "failed", message: "HTTP 429 TPM" });
  });

  test("closed tasks stop polling without reporting a failed test", async () => {
    for (const task of [{ state: "dismissed" }, { state: "failed", dismissed: { by: "me", at: "today" } }, { state: "rejected" }]) {
      let polls = 0;
      const tests = make(async (method) => {
        if (method === "POST") { return created(); }
        polls++;
        return Response.json(task);
      });
      tests.start("gemini");
      await tests.idle();
      expect(polls).toBe(1);
      expect(tests.get("gemini")?.status).toBe("closed");
    }
  });

  test("a refused task fails the test", async () => {
    const tests = make(async () => Response.json({ error: "no" }, { status: 403 }));
    tests.start("zen");
    await tests.idle();
    expect(tests.get("zen")?.message).toContain("HTTP 403");
  });

  test("times out without a pull request", async () => {
    const tests = make(async (method) => (method === "POST" ? created() : Response.json({ state: "running", pr_url: null, reason: null })));
    tests.start("mistral");
    await tests.idle();
    expect(tests.get("mistral")).toMatchObject({ status: "failed", message: "no pull request after the time limit" });
  });

  test("runs one at a time", async () => {
    const tests = make(async (method) => (method === "POST" ? created() : Response.json({ state: "failed", pr_url: null, reason: "x" })));
    tests.start("groq");
    expect(() => tests.start("zen")).toThrow(TaskTestBusyError);
    await tests.idle();
    expect(() => tests.start("zen")).not.toThrow();
    await tests.idle();
  });

  test("a kilo source test pins the harness and is listed by source id", async () => {
    const calls: Array<{ body?: { body: string } }> = [];
    const tests = make(async (method, _path, body) => {
      calls.push({ body: body as { body: string } });
      return method === "POST" ? created() : Response.json({ state: "pr-open", pr_url: "https://github.com/x/y/pull/2", reason: null });
    });
    tests.start("login:kilo");
    await tests.idle();
    expect(calls[0]?.body?.body).toContain("sandbox-harness: kilo");
    expect(tests.all()["login:kilo"]).toMatchObject({ status: "pr_opened", model: "kilo/kilo-auto/free" });
  });

  test("a native source test pins the opencode free model", async () => {
    const calls: Array<{ body?: { body: string } }> = [];
    const tests = make(async (method, _path, body) => {
      calls.push({ body: body as { body: string } });
      return method === "POST" ? created() : Response.json({ state: "failed", pr_url: null, reason: "x" });
    });
    tests.start("native:big-pickle");
    await tests.idle();
    expect(calls[0]?.body?.body).toContain("sandbox-model: native:big-pickle");
  });

  test("a provider without a model has no test", () => {
    expect(() => make(async () => created()).start("kilo")).toThrow(NoTaskTestError);
  });

  test("a stored running record of a dead server reads as failed", () => {
    const first = make(async () => new Promise<Response>(() => {}));
    first.start("groq");
    const second = new TaskTests({ home: (first as unknown as { options: { home: string } }).options.home, forward: async () => created() });
    expect(second.get("groq")).toMatchObject({ status: "failed", message: expect.stringContaining("restart") });
  });
});
