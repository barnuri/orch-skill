import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startTestServer } from "../../test-support/test-server";
import { ClusterKeys } from "../../sandbox/free-keys/cluster-keys";
import { SecretsDirectory } from "../../sandbox/free-keys/secrets-directory";
import { RankingService } from "../../sandbox/ranking/ranking-service";
import { RankingStore } from "../../sandbox/ranking/ranking-store";

const dir = mkdtempSync(join(tmpdir(), "ranking-api-"));
const secrets = new SecretsDirectory(join(dir, "secrets"));
const ranking = new RankingService({ secrets, store: new RankingStore(join(dir, "r")), cluster: new ClusterKeys(secrets, async () => ({ code: 0, stderr: "" })), hubUrl: () => "http://127.0.0.1:1", request: (async () => new Response("x", { status: 500 })) as unknown as typeof fetch });
const open = (owner: boolean): ReturnType<typeof startTestServer> => startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => owner }, ranking });
const json = { "content-type": "application/json" };

describe("ranking controller", () => {
  test("the owner lists five rows and saves a key without an echo", async () => {
    const server = open(true);
    try {
      const list = await server.api("/api/sandbox/ranking");
      expect(list.status).toBe(200);
      expect(((await list.json()) as { rows: unknown[] }).rows).toHaveLength(5);
      const put = await server.api("/api/sandbox/ranking/artificial-analysis/key", { method: "PUT", headers: json, body: JSON.stringify({ key: "SECRET_KEY_ABCDEF" }) });
      expect(put.status).toBe(200);
      expect(await put.text()).not.toContain("SECRET_KEY_ABCDEF");
      expect((await server.api("/api/sandbox/ranking/lmarena/key", { method: "PUT", headers: json, body: JSON.stringify({ key: "x" }) })).status).toBe(400);
      expect((await server.api("/api/sandbox/ranking/refresh", { method: "POST" })).status).toBe(202);
      await ranking.settled();
    } finally {
      server.stop();
    }
  });

  test("a stranger gets the plain 404", async () => {
    const server = open(false);
    try {
      expect((await server.api("/api/sandbox/ranking")).status).toBe(404);
    } finally {
      server.stop();
    }
  });
});
