// test-tier: slow (real dispatch.ts harness use/status)
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";

const previous = process.env["ORCH_DISPATCH"];
const servers: TestServerHandle[] = [];
beforeAll(() => {
  delete process.env["ORCH_DISPATCH"];
});
afterAll(() => {
  for (const srv of servers.splice(0)) srv.stop();
  if (previous !== undefined) process.env["ORCH_DISPATCH"] = previous;
});

const put = (srv: TestServerHandle, body: unknown): Promise<Response> =>
  srv.api("/api/harnesses/active", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("/api/harnesses/active", () => {
  test("PUT sets and clears settings.active_harness; GET reads it; disabled harness is 400", async () => {
    const srv = startTestServer();
    servers.push(srv);
    expect(await (await srv.api("/api/harnesses/active")).json()).toEqual({ active_harness: null });
    const on = await put(srv, { active_harness: "freehand" });
    expect(on.status).toBe(200);
    expect(JSON.parse(srv.home.read("profiles.json")).settings.active_harness).toBe("freehand");
    expect(await (await srv.api("/api/harnesses/active")).json()).toEqual({ active_harness: "freehand" });
    expect((await put(srv, { active_harness: "bogus" })).status).toBe(400);
    const off = await put(srv, { active_harness: null });
    expect(off.status).toBe(200);
    expect(JSON.parse(srv.home.read("profiles.json")).settings.active_harness).toBeUndefined();
  });
});
