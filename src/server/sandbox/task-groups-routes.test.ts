import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { StatusSourceRegistry } from "../health/status-sources";
import { startFakeDispatcher, type FakeDispatcherCall } from "../test-support/fake-dispatcher";
import { startTestServer } from "../test-support/test-server";

const TOKEN = "dispatcher-secret-token";
const VARIABLE = "AGENT_SANDBOX_STATUS_TOKEN";
const original = process.env[VARIABLE];
let fake: ReturnType<typeof startFakeDispatcher>;
let srv: ReturnType<typeof startTestServer>;

beforeAll(() => {
  fake = startFakeDispatcher(TOKEN);
  srv = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true } });
  process.env[VARIABLE] = TOKEN;
  new StatusSourceRegistry(srv.home.path).create({ id: "agent-dispatcher", name: "agent-sandbox", url: `${fake.url}/status`, headers_from_env: { Authorization: VARIABLE } });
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

describe("/api/sandbox task groups", () => {
  test("POST /tasks with repos forwards the group shape and keeps the single shape", async () => {
    const res = await post("/api/sandbox/tasks", { repos: ["barnuri/demo", "barnuri/other"], title: "Rename", body: "all" });
    expect(res.status).toBe(201);
    expect((await res.json()).group_id).toBe("g-1");
    expect(last().body).toEqual({ repos: ["barnuri/demo", "barnuri/other"], title: "Rename", body: "all" });
    expect((await post("/api/sandbox/tasks", { repo: "barnuri/demo", title: "One", body: "" })).status).toBe(201);
    expect(last().body).toEqual({ repo: "barnuri/demo", title: "One", body: "" });
  });

  test("rejects an empty or oversized repos list, a bad name, and both repo and repos", async () => {
    const nine = Array.from({ length: 9 }, (_, i) => `o/r${i}`);
    expect((await post("/api/sandbox/tasks", { repos: [], title: "x", body: "" })).status).toBe(400);
    expect((await post("/api/sandbox/tasks", { repos: nine, title: "x", body: "" })).status).toBe(400);
    expect((await post("/api/sandbox/tasks", { repos: ["bad name"], title: "x", body: "" })).status).toBe(400);
    expect((await post("/api/sandbox/tasks", { repo: "o/r", repos: ["o/r"], title: "x", body: "" })).status).toBe(400);
  });

  test("lists and reads groups", async () => {
    const list = await (await srv.api("/api/sandbox/task-groups")).json();
    expect(list.groups[0].id).toBe("g-1");
    expect(last().path).toBe("/task-groups");
    expect((await (await srv.api("/api/sandbox/task-groups/g-1")).json()).state).toBe("running");
    expect((await srv.api("/api/sandbox/task-groups/..%2Fx")).status).toBe(400);
  });

  test("cancel and retry forward with and without a repo", async () => {
    expect((await post("/api/sandbox/task-groups/g-1/cancel", {})).status).toBe(200);
    expect(last()).toMatchObject({ method: "POST", path: "/task-groups/g-1/cancel", body: {} });
    expect((await post("/api/sandbox/task-groups/g-1/retry", { repo: "barnuri/demo" })).status).toBe(200);
    expect(last()).toMatchObject({ path: "/task-groups/g-1/retry", body: { repo: "barnuri/demo" } });
    expect((await post("/api/sandbox/task-groups/g-1/retry", { repo: "bad name" })).status).toBe(400);
  });

  test("requires the orch token", async () => {
    expect((await srv.api("/api/sandbox/task-groups", {}, false)).status).toBe(401);
  });
});
