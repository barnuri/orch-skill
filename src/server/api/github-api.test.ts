import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync } from "node:fs";

import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";

const handles: TestServerHandle[] = [];
const fakeGitHub = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/conversions")) {
      return Response.json({
        id: 8,
        slug: "orch-agent",
        name: "orch-agent",
        client_id: "client-id",
        client_secret: "do-not-return-secret",
        pem: "do-not-return-key",
        webhook_secret: "do-not-return-webhook",
        html_url: "https://github.test/apps/orch-agent",
      });
    }
    if (path === "/login/device/code") {
      return Response.json({
        device_code: "hidden-device-code",
        user_code: "ABCD-1234",
        verification_uri: "https://github.test/login/device",
        expires_in: 900,
        interval: 5,
      });
    }
    if (path === "/login/oauth/access_token") {
      return Response.json({
        access_token: "do-not-return-token",
        token_type: "bearer",
        scope: "repo",
        refresh_token: "do-not-return-refresh",
        expires_in: 3600,
        refresh_token_expires_in: 15_000,
      });
    }
    if (path === "/user") {
      return Response.json({ login: "barnuri" });
    }
    if (["POST", "PUT"].includes(request.method) && /\/(issues|pulls|contents\/.+)$/.test(path)) {
      const readOnly = request.headers.get("authorization") === "Bearer read-only-token";
      return new Response("{}", { status: readOnly ? 403 : 422 });
    }
    if (
      [
        "/repos/barnuri/orch-skill",
        "/repos/barnuri/orch-skill/issues",
        "/repos/barnuri/orch-skill/pulls",
        "/repos/barnuri/orch-skill/contents",
        "/repos/barnuri/orch-skill/actions/workflows",
        "/repos/barnuri/orch-skill/actions/secrets",
        "/repos/barnuri/orch-skill/hooks",
        "/repos/barnuri/orch-skill/environments",
      ].includes(path)
    ) {
      if (path.includes("/actions/") || path.endsWith("/hooks") || path.endsWith("/environments")) {
        return new Response(null, { status: 403 });
      }
      const permission = path.endsWith("/issues")
        ? "Issues=write"
        : path.endsWith("/pulls")
          ? "Pull requests=write"
          : path.endsWith("/contents")
            ? "Contents=write"
            : "Metadata=read";
      return new Response(null, { status: 200, headers: { "X-Accepted-GitHub-Permissions": permission } });
    }
    if (path === "/user/installations")
      return Response.json({
        installations: [
          {
            id: 12,
            account: { login: "barnuri", type: "User" },
            repository_selection: "selected",
            permissions: { contents: "write" },
          },
        ],
      });
    if (path === "/user/installations/12/repositories")
      return Response.json({
        repositories: [
          {
            id: 7,
            name: "orch-skill",
            full_name: "barnuri/orch-skill",
            private: false,
            default_branch: "master",
            updated_at: "2026-12-10T10:00:00Z",
          },
        ],
      });
    if (path === "/user/repos")
      return Response.json([
        {
          id: 7,
          name: "orch-skill",
          full_name: "barnuri/orch-skill",
          private: false,
          default_branch: "master",
          updated_at: "2026-12-10T10:00:00Z",
        },
        {
          id: 9,
          name: "private-notes",
          full_name: "barnuri/private-notes",
          private: true,
          default_branch: "main",
          updated_at: null,
        },
      ]);
    if (path.endsWith("/rules/branches/master")) return Response.json([{ type: "non_fast_forward" }]);
    return new Response(null, { status: 204 });
  },
});
const fakeBase = `http://127.0.0.1:${fakeGitHub.port}`;

function server(options: Parameters<typeof startTestServer>[0] = {}): TestServerHandle {
  const value = startTestServer({
    githubEndpoints: { apiBaseUrl: fakeBase, webBaseUrl: fakeBase },
    ...options,
  });
  handles.push(value);
  return value;
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

async function authorizeUser(srv: TestServerHandle): Promise<void> {
  await srv.api("/api/github/app/callback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: "one-time-code" }),
  });
  const started = await json(await srv.api("/api/github/app/device", { method: "POST" }));
  expect(started).not.toHaveProperty("device_code");
  await srv.api("/api/github/app/device/complete", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ authorization_id: started.authorization_id }),
  });
}

afterEach(() => {
  for (const value of handles.splice(0)) value.stop();
});

describe("GitHub connector API", () => {
  test("requires auth and returns a real empty state before App creation", async () => {
    const srv = server();
    expect((await srv.api("/api/github/app", {}, false)).status).toBe(401);
    const body = await json(await srv.api("/api/github/app"));
    expect(body.configured).toBe(false);
    expect(body).not.toHaveProperty("client_secret");
  });

  test("validates a token without saving or returning it", async () => {
    const srv = server();
    const token = "request-scoped-token-sentinel";
    const response = await srv.api("/api/github/token/validate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, repositories: ["barnuri/orch-skill"] }),
    });
    const body = await json(response);

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      valid: true,
      account: "barnuri",
      repositories: ["barnuri/orch-skill"],
      extra_permissions: [],
      warnings: [],
    });
    expect(body.permissions).toContainEqual({ name: "Contents", access: "write" });
    expect(JSON.stringify(body)).not.toContain(token);
    expect(existsSync(srv.home.resolve("github/token.json"))).toBe(false);
  });

  test("a token whose empty writes are refused with 403 is not valid", async () => {
    const srv = server();
    const body = await json(
      await srv.api("/api/github/token/validate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "read-only-token", repositories: ["barnuri/orch-skill"] }),
      }),
    );
    expect(body.valid).toBe(false);
    expect(body.permissions).toContainEqual({ name: "Issues", access: "none" });
  });

  test("starts and completes the manifest flow without returning secrets", async () => {
    const srv = server();
    const started = await json(
      await srv.api("/api/github/app/manifest", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: "barnuri" }),
      }),
    );
    expect(String(started.url)).toContain("/barnuri/settings/apps/new");
    const completed = await srv.api("/api/github/app/callback", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "one-time-code" }),
    });
    const body = await json(completed);
    expect(completed.status).toBe(200);
    expect(body).toMatchObject({ configured: true, id: 8, slug: "orch-agent", has_user_token: false });
    expect(JSON.stringify(body)).not.toMatch(/do-not-return|private-key|client_secret/);
    chmodSync(srv.home.resolve("github/credentials.json"), 0o644);
    expect((await json(await srv.api("/api/github/app"))).configured).toBe(true);
    expect(srv.home.mode("github/credentials.json")).toBe(0o600);
  });

  test("lists installations and repositories and never returns tokens", async () => {
    const srv = server();
    await authorizeUser(srv);
    const installations = await json(await srv.api("/api/github/installations"));
    expect(installations).toEqual({
      items: [
        {
          id: 12,
          account: "barnuri",
          account_type: "User",
          repository_selection: "selected",
          permissions: { contents: "write" },
        },
      ],
    });
    const repositories = await json(await srv.api("/api/github/installations/12/repositories"));
    expect(repositories).toMatchObject({
      installation_id: 12,
      selected: [{ id: 7, ruleset: "active", selected: true }],
    });
    expect(JSON.stringify(repositories)).not.toContain("do-not-return-token");
  });

  test("adds, removes, and returns a D29-safe ruleset plan", async () => {
    const srv = server();
    await authorizeUser(srv);
    expect((await srv.api("/api/github/installations/12/repositories/9", { method: "PUT" })).status).toBe(200);
    expect((await srv.api("/api/github/installations/12/repositories/9", { method: "DELETE" })).status).toBe(200);
    const plan = await json(
      await srv.api("/api/github/rulesets/plan", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ owner: "barnuri", repo: "orch-skill", default_branch: "master" }),
      }),
    );
    expect(plan.can_apply_as_app).toBe(false);
    expect(String(JSON.stringify(plan))).toContain("ghx");
    expect(String(JSON.stringify(plan))).not.toContain("merge permission");
  });
});

process.on("beforeExit", () => {
  fakeGitHub.stop(true);
});
