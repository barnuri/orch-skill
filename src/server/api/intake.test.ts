import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";

const servers: TestServerHandle[] = [];
let previousDispatch: string | undefined;
let previousClaudeBin: string | undefined;

beforeEach(() => {
  previousDispatch = process.env.ORCH_DISPATCH;
  previousClaudeBin = process.env.ORCH_CHAT_CLAUDE_BIN;
  process.env.ORCH_DISPATCH = join(import.meta.dir, "../test-support/fake-dispatch.ts");
  process.env.ORCH_CHAT_CLAUDE_BIN = join(import.meta.dir, "../chats/testing/fake-claude.ts");
});

afterEach(() => {
  for (const srv of servers.splice(0)) {
    srv.stop();
  }
  if (previousDispatch === undefined) {
    delete process.env.ORCH_DISPATCH;
  } else {
    process.env.ORCH_DISPATCH = previousDispatch;
  }
  if (previousClaudeBin === undefined) {
    delete process.env.ORCH_CHAT_CLAUDE_BIN;
  } else {
    process.env.ORCH_CHAT_CLAUDE_BIN = previousClaudeBin;
  }
});

function server(): TestServerHandle {
  const srv = startTestServer();
  servers.push(srv);
  return srv;
}

function post(srv: TestServerHandle, body: unknown, auth = true): Promise<Response> {
  return srv.api("/api/intake", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }, auth);
}

const metadata = { issue: "https://github.com/acme/repo/issues/42", repo: "acme/repo", trace_id: "trace-42" };

describe("POST /api/intake", () => {
  test("requires the dashboard bearer token", async () => {
    expect((await post(server(), { kind: "run", title: "Fix it", prompt: "Fix #42", ...metadata }, false)).status).toBe(401);
  });

  test("rejects unknown fields and missing task metadata", async () => {
    const srv = server();
    expect((await post(srv, { kind: "run", title: "Fix it", prompt: "Fix #42", extra: true, ...metadata })).status).toBe(400);
    expect((await post(srv, { kind: "run", title: "Fix it", prompt: "Fix #42", issue: "42", repo: "acme/repo" })).status).toBe(400);
  });

  test("creates and submits a chat with task metadata", async () => {
    const srv = server();
    const profilesPath = join(srv.home.path, "profiles.json");
    const profiles = JSON.parse(readFileSync(profilesPath, "utf8")) as { profiles: Record<string, { usage?: string[] }> };
    const profile = profiles.profiles["claude-default"];
    if (profile === undefined) {
      throw new Error("claude-default profile is missing");
    }
    profile.usage = ["chat", "runs"];
    await Bun.write(profilesPath, JSON.stringify(profiles));
    const response = await post(srv, {
      kind: "chat", title: "Fix intake", prompt: "Implement task O14",
      harness: "claude", profile: "claude-default", ...metadata,
    });
    expect(response.status).toBe(201);
    const body = await response.json() as { kind: string; id: string; metadata: { trace_id: string } };
    expect(body.kind).toBe("chat");
    expect(body.metadata.trace_id).toBe("trace-42");
    const chat = await (await srv.api(`/api/chats/${body.id}`)).json() as { status: string };
    expect(chat.status).toBe("running");
  });

  test("starts a run through dispatch and preserves task metadata in its description", async () => {
    const srv = server();
    const response = await post(srv, { kind: "run", id: "external-42", title: "Fix intake", prompt: "Implement task O14", data_policy: "no-train", ...metadata });
    expect(response.status).toBe(201);
    const body = await response.json() as { id: string; url: string };
    expect(body.id).toBe("external-42");
    expect(body.url).toBe("/#/run/external-42");
    const call = readFileSync(join(srv.home.path, "fake-dispatch.actions"), "utf8");
    expect(call).toContain("run start Fix intake --id external-42 --description");
    expect(call).toContain('"trace_id":"trace-42"');
  });
});
