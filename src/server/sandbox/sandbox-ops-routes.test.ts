import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { StatusSourceRegistry } from "../health/status-sources";
import { startFakeDispatcher, type FakeDispatcherCall } from "../test-support/fake-dispatcher";
import { startTestServer } from "../test-support/test-server";

const TOKEN = "dispatcher-secret-token";
const VARIABLE = "AGENT_SANDBOX_STATUS_TOKEN";
const original = process.env[VARIABLE];
const ID = "11111111-1111-4111-8111-111111111111";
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
const last = (): FakeDispatcherCall => fake.calls[fake.calls.length - 1] as FakeDispatcherCall;

describe("/api/sandbox ops", () => {
  test("asks and findings forward with the query", async () => {
    await srv.api("/api/sandbox/asks?cap=3");
    expect(last().path).toBe("/asks?cap=3");
    await srv.api("/api/sandbox/findings");
    expect(last().path).toBe("/findings");
  });

  test("task logs, workers and dispatcher log forward with the query", async () => {
    await srv.api(`/api/sandbox/tasks/${ID}/logs?tail=50`);
    expect(last()).toMatchObject({ method: "GET", path: `/tasks/${ID}/logs?tail=50`, authorization: `Bearer ${TOKEN}` });
    await srv.api("/api/sandbox/workers");
    expect(last().path).toBe("/workers");
    await srv.api("/api/sandbox/logs/dispatcher?since=5m&grep=boom");
    expect(last().path).toBe("/logs/dispatcher?since=5m&grep=boom");
  });
  test("rollout start passes the admin token and the body; status reads by id", async () => {
    const res = await srv.api("/api/sandbox/ops/rollout", { method: "POST", headers: { "Content-Type": "application/json", "X-Ops-Admin-Token": "adm" }, body: JSON.stringify({ commit: "abcdef1" }) });
    expect(res.status).toBe(202);
    expect(last()).toMatchObject({ path: "/ops/rollout", adminToken: "adm", body: { commit: "abcdef1" } });
    await srv.api(`/api/sandbox/ops/rollout/${ID}`);
    expect(last().path).toBe(`/ops/rollout/${ID}`);
    expect((await srv.api("/api/sandbox/ops/rollout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ commit: "nope!" }) })).status).toBe(400);
  });
  test("O5-O10 forward to the dispatcher with the admin token", async () => {
    const post = (path: string, body?: unknown) => srv.api(`/api/sandbox${path}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Ops-Admin-Token": "adm" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    await srv.api("/api/sandbox/ops/status");
    expect(last().path).toBe("/ops/status");
    await post("/ops/host-orch/update", { commit: "abcdef1" });
    expect(last()).toMatchObject({ path: "/ops/host-orch/update", adminToken: "adm", body: { commit: "abcdef1" } });
    await post("/ops/restart", { component: "llm-hub" });
    expect(last()).toMatchObject({ path: "/ops/restart", body: { component: "llm-hub" } });
    await srv.api(`/api/sandbox/tasks/${ID}/workspace`);
    expect(last().path).toBe(`/tasks/${ID}/workspace`);
    await srv.api(`/api/sandbox/tasks/${ID}/raw`);
    expect(last().path).toBe(`/tasks/${ID}/raw`);
    await post(`/tasks/${ID}/children/src1/retry`);
    expect(last()).toMatchObject({ path: `/tasks/${ID}/children/src1/retry`, adminToken: "adm" });
    await post(`/tasks/${ID}/children/src1/cancel`);
    expect(last().path).toBe(`/tasks/${ID}/children/src1/cancel`);
  });
});
