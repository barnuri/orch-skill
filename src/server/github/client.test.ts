import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { GitHubClient, GitHubRequestError } from "./client";

interface SeenRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: string;
}

const seen: SeenRequest[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    seen.push({
      method: request.method,
      path: url.pathname,
      authorization: request.headers.get("authorization"),
      body: await request.text(),
    });
    if (url.pathname.endsWith("/conversions")) {
      return Response.json({ id: 1, slug: "sandbox", name: "Sandbox", client_id: "cid", client_secret: "secret", pem: "pem", webhook_secret: null, html_url: "http://example/app" });
    }
    if (url.pathname === "/login/device/code") {
      return Response.json({ device_code: "dc", user_code: "UC", verification_uri: "http://example/verify", expires_in: 900, interval: 5 });
    }
    if (url.pathname === "/login/oauth/access_token") {
      return Response.json({ access_token: "at", token_type: "bearer", scope: "repo", refresh_token: "rt", expires_in: 3600, refresh_token_expires_in: 15_000 });
    }
    if (url.pathname === "/user/installations") {
      const page = url.searchParams.get("page");
      if (page === "2") return Response.json([{ id: 10 }]);
      return Response.json([{ id: 9 }], { headers: { Link: `<${url.origin}/user/installations?per_page=100&page=2>; rel="next"` } });
    }
    if (url.pathname === "/repos/acme/app/rules/branches/main") {
      return Response.json([{ type: "required_status_checks" }]);
    }
    if (url.pathname === "/error") {
      return Response.json({ message: "bad token" }, { status: 401 });
    }
    return new Response(null, { status: 204 });
  },
});
const base = `http://127.0.0.1:${server.port}`;
const client = new GitHubClient({ endpoints: { apiBaseUrl: base, webBaseUrl: base } });

afterAll(() => server.stop(true));

beforeAll(() => seen.length = 0);

describe("GitHub App manifest", () => {
  test("builds an owner-scoped settings URL and converts the callback code", async () => {
    const url = client.manifestUrl("barnuri", { name: "Sandbox" });
    expect(url.pathname).toBe("/barnuri/settings/apps/new");
    expect(JSON.parse(url.searchParams.get("manifest") ?? "{}")).toEqual({ name: "Sandbox" });

    const app = await client.convertManifest("code value");
    expect(app.id).toBe(1);
    expect(seen.at(-1)?.path).toBe("/app-manifests/code%20value/conversions");
  });
});

describe("OAuth device flow", () => {
  test("starts, polls, and refreshes without putting secrets in URLs", async () => {
    const device = await client.startDeviceFlow("cid", "repo");
    expect(device.user_code).toBe("UC");
    expect(seen.at(-1)?.body).toContain("client_id=cid");

    const token = await client.pollDeviceFlow("cid", "dc");
    expect(token.refresh_token).toBe("rt");
    expect(seen.at(-1)?.body).toContain("device_code=dc");

    const refreshed = await client.refreshUserToken("cid", "client-secret", "refresh-secret");
    expect(refreshed.access_token).toBe("at");
    const last = seen.at(-1);
    expect(last?.path).toBe("/login/oauth/access_token");
    expect(last?.body).toContain("grant_type=refresh_token");
    expect(last?.body).toContain("refresh_token=refresh-secret");
  });
});

describe("installation and ruleset API", () => {
  test("lists installations, adds and removes repositories, and checks branch rules", async () => {
    expect(await client.listUserInstallations("user-token")).toEqual([{ id: 9 }, { id: 10 }]);
    await client.addInstallationRepository("user-token", 9, 12);
    await client.removeInstallationRepository("user-token", 9, 12);
    expect(await client.checkRuleset("metadata-token", "acme", "app", "main")).toEqual([{ type: "required_status_checks" }]);

    expect(seen.filter((request) => request.path.endsWith("/repositories/12")).map((request) => request.method)).toEqual(["PUT", "DELETE"]);
    expect(seen.at(-1)?.authorization).toBe("Bearer metadata-token");
  });
});

describe("errors", () => {
  test("reports GitHub status and does not print request credentials", async () => {
    const failing = new GitHubClient({
      endpoints: { apiBaseUrl: base, webBaseUrl: base },
      fetchFn: async (input, init) => {
        const request = new Request(input, init);
        return request.url.includes("/secret-failure/")
          ? Response.json({ message: request.headers.get("authorization") }, { status: 401 })
          : fetch(input, init);
      },
    });
    const promise = failing.checkRuleset("do-not-log-this-token", "acme", "secret-failure", "main");
    const error = await promise.catch((caught) => caught);
    expect(error).toBeInstanceOf(GitHubRequestError);
    expect((error as GitHubRequestError).status).toBe(401);
    expect(String(error)).not.toContain("do-not-log-this-token");
  });
});
