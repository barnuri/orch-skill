import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";

const servers: TestServerHandle[] = [];
afterEach(() => { for (const server of servers.splice(0)) { server.stop(); } });

describe("run retro API", () => {
  test("GET /api/runs/{id}/retro builds the retro, adds the next-run text, and 404s an unknown run", async () => {
    const srv = startTestServer();
    servers.push(srv);
    const dir = join(srv.home.path, "runs", "r1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "state.json"), JSON.stringify({ run_id: "r1", title: "t", status: "done", started: "2026-01-01T10:00:00Z", finished: "2026-01-01T10:10:00Z", nodes: [], edges: [] }));
    writeFileSync(join(dir, "retro-next.md"), "- T1: queue the next round\n");
    const res = await srv.api("/api/runs/r1/retro");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.retro.run_id).toBe("r1");
    expect(body.next).toContain("T1");
    expect(body.markdown).toContain("## What to change next run");
    expect((await srv.api("/api/runs/nope/retro")).status).toBe(404);
  });
});
