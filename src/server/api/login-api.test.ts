import { afterEach, describe, expect, test } from "bun:test";

import type { LoginRunner } from "../logins/login-runner";
import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";

const servers: TestServerHandle[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.stop();
  }
});

function server(runner: LoginRunner): TestServerHandle {
  const handle = startTestServer({ loginRunner: runner });
  servers.push(handle);
  return handle;
}

describe("login API", () => {
  test("returns start, status, events, and stop responses", async () => {
    let stopped = false;
    const runner = {
      start: async (input: { harness: string }) => ({ id: "login-1", harness: input.harness, state: "running", output: "" }),
      get: () => ({ id: "login-1", harness: "copilot", state: "running", output: "device code" }),
      stream: () => new Response("event: state\ndata: {}\n\n", { headers: { "Content-Type": "text/event-stream" } }),
      stop: async () => { stopped = true; return true; },
    } as unknown as LoginRunner;
    const srv = server(runner);

    const start = await srv.api("/api/harnesses/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ harness: "copilot" }),
    });
    expect(start.status).toBe(201);
    expect((await start.json()).id).toBe("login-1");
    expect((await srv.api("/api/harnesses/login/login-1")).status).toBe(200);
    expect((await srv.api("/api/harnesses/login/login-1/events")).headers.get("content-type")).toContain("text/event-stream");
    expect((await srv.api("/api/harnesses/login/login-1/stop", { method: "POST" })).status).toBe(200);
    expect(stopped).toBeTrue();
  });

  test("rejects invalid harness names before the runner starts", async () => {
    let started = false;
    const runner = { start: async () => { started = true; return {}; } } as unknown as LoginRunner;
    const srv = server(runner);
    const response = await srv.api("/api/harnesses/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ harness: "../copilot" }),
    });
    expect(response.status).toBe(400);
    expect(started).toBeFalse();
  });
});
