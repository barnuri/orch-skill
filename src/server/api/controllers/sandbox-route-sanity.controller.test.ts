import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { comboId, type RouteCandidate } from "../../../shared/route-sanity";
import { RouteSanityService } from "../../sandbox/route-sanity/route-sanity-service";
import { startTestServer } from "../../test-support/test-server";
import { SandboxRouteSanityController } from "./sandbox-route-sanity.controller";

const cand: RouteCandidate = { host: "local", route: "hub", provider: "p", harness: "freehand", model: "m", free: true, unavailableReason: null };
const home = mkdtempSync(join(tmpdir(), "route-sanity-api-"));
const service = new RouteSanityService({ home, discover: () => [cand], probe: async () => ({ actualModel: "m", toolUseOk: true }) });
const open = (owner: boolean): ReturnType<typeof startTestServer> => startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => owner }, routeSanity: service });
const json = { "content-type": "application/json" };
const post = (path: string, ids?: unknown) => ({ path, init: { method: "POST", headers: json, body: JSON.stringify({ ids }) } });

describe("route sanity controller", () => {
  test("owner lists, previews, rejects bad selections and runs", async () => {
    const server = open(true);
    try {
      const list = (await (await server.api("/api/sandbox/route-sanity")).json()) as { rows: unknown[]; running: boolean };
      expect(list.rows).toHaveLength(1);
      expect(list.running).toBe(false);
      for (const bad of [[], ["nope"], undefined]) {
        const r = post("/api/sandbox/route-sanity/preview", bad);
        expect((await server.api(r.path, r.init)).status).toBe(400);
      }
      const ok = post("/api/sandbox/route-sanity/preview", [comboId(cand)]);
      expect(((await (await server.api(ok.path, ok.init)).json()) as { callCount: number }).callCount).toBe(1);
      const run = post("/api/sandbox/route-sanity/run", [comboId(cand)]);
      expect((await server.api(run.path, run.init)).status).toBe(200);
      await service.idle();
      expect(((await (await server.api("/api/sandbox/route-sanity/cancel", { method: "POST" })).json()) as { cancelled: boolean }).cancelled).toBe(false);
    } finally {
      server.stop();
    }
  });

  test("a stranger gets 404 everywhere", async () => {
    const server = open(false);
    try {
      expect((await server.api("/api/sandbox/route-sanity")).status).toBe(404);
      const r = post("/api/sandbox/route-sanity/run", [comboId(cand)]);
      expect((await server.api(r.path, r.init)).status).toBe(404);
    } finally {
      server.stop();
    }
  });
});

test("a batch that ends while the rows are read is still reported as running", async () => {
  let running = true;
  const controller = new SandboxRouteSanityController({
    list: async () => {
      running = false;
      return [];
    },
    isRunning: () => running,
    preview: () => Promise.reject(new Error("unused")),
    start: () => Promise.reject(new Error("unused")),
    cancel: () => false,
  });
  expect(await (await controller.rows()).json()).toEqual({ rows: [], running: true });
});
