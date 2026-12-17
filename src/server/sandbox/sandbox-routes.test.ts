import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { StatusSourceRegistry } from "../health/status-sources";
import { startTestServer } from "../test-support/test-server";
import { startFakeDispatcher, type FakeDispatcherCall } from "../test-support/fake-dispatcher";

const TOKEN = "dispatcher-secret-token";
const VARIABLE = "AGENT_SANDBOX_STATUS_TOKEN";
const original = process.env[VARIABLE];
let fake: ReturnType<typeof startFakeDispatcher>;
let srv: ReturnType<typeof startTestServer>;

beforeAll(() => {
  fake = startFakeDispatcher(TOKEN);
  srv = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true } });
  process.env[VARIABLE] = TOKEN;
  new StatusSourceRegistry(srv.home.path).create({
    id: "agent-dispatcher", name: "agent-sandbox (minikube)", url: `${fake.url}/status`,
    headers_from_env: { Authorization: VARIABLE },
  });
});

afterAll(() => {
  srv.stop();
  fake.stop();
  if (original === undefined) delete process.env[VARIABLE];
  else process.env[VARIABLE] = original;
});

const post = (path: string, body: unknown): Promise<Response> =>
  srv.api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const last = (): FakeDispatcherCall => fake.calls[fake.calls.length - 1] as FakeDispatcherCall;

describe("/api/sandbox", () => {
  test("lists tasks with the server-side token and never leaks it", async () => {
    const res = await srv.api("/api/sandbox/tasks?state=running&repo=barnuri/demo");
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text)[0].id).toBe("t-1");
    expect(text).not.toContain(TOKEN);
    expect(last().authorization).toBe(`Bearer ${TOKEN}`);
    expect(last().path).toBe("/tasks?state=running&repo=barnuri%2Fdemo");
  });

  test("stats forward since and kind and reject a bad kind", async () => {
    await srv.api("/api/sandbox/stats?kind=matrix&since=2026-12-10T00%3A00%3A00.000Z");
    expect(last().path).toBe("/stats?since=2026-12-10T00%3A00%3A00.000Z&kind=matrix");
    expect((await srv.api("/api/sandbox/stats?kind=bogus")).status).toBe(400);
  });

  test("results forward the filters, drop empty ones and reject a bad kind", async () => {
    await srv.api("/api/sandbox/results?kind=commits&repo=barnuri%2Fdemo&q=&cursor=30");
    expect(last().path).toBe("/results?kind=commits&repo=barnuri%2Fdemo&cursor=30");
    expect((await srv.api("/api/sandbox/results?kind=bogus")).status).toBe(400);
  });

  test("repository access: pages with the query, allows and removes, validates", async () => {
    const page = await srv.api("/api/sandbox/repos/accessible?q=demo&page=2&per_page=25&allowed=1");
    expect(page.status).toBe(200);
    expect(last().path).toBe("/repos/accessible?q=demo&page=2&per_page=25&allowed=1");
    expect((await page.json()).total).toBe(1);
    expect((await srv.api("/api/sandbox/repos/accessible?per_page=500")).status).toBe(400);
    const allowed = await post("/api/sandbox/repos/allowed", { repo: "barnuri/demo" });
    expect(allowed.status).toBe(200);
    expect(last().body).toEqual({ repo: "barnuri/demo" });
    expect((await post("/api/sandbox/repos/allowed/remove", { repo: "barnuri/demo" })).status).toBe(200);
    expect(last().path).toBe("/repos/allowed/remove");
    expect((await post("/api/sandbox/repos/allowed", { repo: "nope" })).status).toBe(400);
  });

  test("creates a task and validates the input", async () => {
    const ok = await post("/api/sandbox/tasks", { repo: "barnuri/demo", title: "Fix it", body: "details", privacy: "no-train" });
    expect(ok.status).toBe(201);
    expect(last().body).toEqual({ repo: "barnuri/demo", title: "Fix it", body: "details", privacy: "no-train" });
    expect((await post("/api/sandbox/tasks", { repo: "not a repo", title: "x", body: "" })).status).toBe(400);
    expect((await post("/api/sandbox/tasks", { repo: "barnuri/demo", title: "x".repeat(201), body: "" })).status).toBe(400);
    expect((await post("/api/sandbox/tasks", { repo: "barnuri/demo", title: "x", body: "", extra: 1 })).status).toBe(400);
    const matrix = await post("/api/sandbox/tasks", { repo: "barnuri/demo", title: "x", body: "", matrix: "free,harnesses" });
    expect(matrix.status).toBe(201);
    expect(last().body).toMatchObject({ matrix: "free,harnesses" });
    expect((await post("/api/sandbox/tasks", { repo: "barnuri/demo", title: "x", body: "", matrix: "paid" })).status).toBe(400);
    expect((await post("/api/sandbox/tasks", { repo: "barnuri/demo", title: "x", body: "", ultracode: true })).status).toBe(201);
    expect(last().body).toMatchObject({ ultracode: true });
    await srv.api("/api/sandbox/matrix/options");
    expect(last().path).toBe("/matrix/options");
  });

  test("reads one task, rejects a bad id", async () => {
    expect((await (await srv.api("/api/sandbox/tasks/t-1")).json()).state).toBe("running");
    expect((await srv.api("/api/sandbox/tasks/..%2Fadmin")).status).toBe(400);
  });

  test("streams events through untouched", async () => {
    const res = await srv.api("/api/sandbox/tasks/t-1/events");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await res.text()).toContain('data: {"line":"cloning"}');
  });

  test("message, cancel and retry forward as POST", async () => {
    expect((await post("/api/sandbox/tasks/t-1/messages", { text: "try again" })).status).toBe(202);
    expect(last()).toMatchObject({ path: "/tasks/t-1/messages", body: { text: "try again" } });
    expect((await post("/api/sandbox/tasks/t-1/cancel", {})).status).toBe(202);
    expect(last().path).toBe("/tasks/t-1/cancel");
    expect((await post("/api/sandbox/tasks/t-1/retry", {})).status).toBe(202);
    expect((await post("/api/sandbox/tasks/t-1/messages", { text: "" })).status).toBe(400);
  });

  test("chat streams the answer and the chat id; chat task forwards", async () => {
    const res = await post("/api/sandbox/chat", { chat_id: "c-00000001", repo: "barnuri/demo", messages: [{ role: "user", content: "hi" }] });
    expect(await res.text()).toBe("The repo has one package.");
    expect(res.headers.get("x-chat-id")).toBe("c-1");
    expect((await post("/api/sandbox/chat/c-1/task", { title: "From chat" })).status).toBe(202);
    expect(last().path).toBe("/chat/c-1/task");
    expect((await post("/api/sandbox/chat", { repo: "barnuri/demo", messages: [] })).status).toBe(400);
  });

  test("requires the orch token", async () => {
    expect((await srv.api("/api/sandbox/tasks", {}, false)).status).toBe(401);
  });

  test("answers 503 without a token and 502 when the dispatcher is down", async () => {
    delete process.env[VARIABLE];
    const missing = await srv.api("/api/sandbox/tasks");
    expect(missing.status).toBe(503);
    expect((await missing.json()).error).toContain(VARIABLE);
    process.env[VARIABLE] = TOKEN;
    new StatusSourceRegistry(srv.home.path).update("agent-dispatcher", { url: "http://127.0.0.1:1/status" });
    expect((await srv.api("/api/sandbox/tasks")).status).toBe(502);
    new StatusSourceRegistry(srv.home.path).update("agent-dispatcher", { url: `${fake.url}/status` });
  });

  test("answers 503 when no source is registered", async () => {
    const other = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true } });
    try {
      expect((await other.api("/api/sandbox/tasks")).status).toBe(503);
    } finally {
      other.stop();
    }
  });
});
