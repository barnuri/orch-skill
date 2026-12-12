import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { StatusSourceRegistry } from "../health/status-sources";
import { startTestServer } from "../test-support/test-server";
import { TempHome } from "../test-support/temp-home";
import { OWNER_ENV_VARIABLE, OWNER_FILE, SandboxAccess, type LoginReader } from "./sandbox-access";

const TOKEN_VARIABLE = "AGENT_SANDBOX_STATUS_TOKEN";
let home: TempHome;

beforeEach(() => {
  home = TempHome.create();
});
afterEach(() => home.dispose());

function install(path: string): void {
  new StatusSourceRegistry(path).create({ id: "agent-dispatcher", name: "agent-sandbox", url: "http://127.0.0.1:9/status", headers_from_env: { Authorization: TOKEN_VARIABLE } });
}

function access(path: string, login: LoginReader, env: Record<string, string | undefined> = { [OWNER_ENV_VARIABLE]: "barnuri" }, now?: () => number): SandboxAccess {
  return new SandboxAccess({ home: path, env, readLogin: login, ...(now === undefined ? {} : { now }) });
}

describe("SandboxAccess.visible", () => {
  test("installed and the login is the owner: visible", async () => {
    install(home.path);
    expect(await access(home.path, async () => "barnuri").visible()).toBe(true);
  });

  test("the owner comparison ignores case", async () => {
    install(home.path);
    expect(await access(home.path, async () => "BarNuri").visible()).toBe(true);
  });

  test("installed and another login: hidden", async () => {
    install(home.path);
    expect(await access(home.path, async () => "someone-else").visible()).toBe(false);
  });

  test("not installed: hidden, and gh is never asked", async () => {
    let asked = 0;
    expect(await access(home.path, async () => { asked += 1; return "barnuri"; }).visible()).toBe(false);
    expect(asked).toBe(0);
  });

  test("no gh login: hidden", async () => {
    install(home.path);
    expect(await access(home.path, async () => null).visible()).toBe(false);
  });

  test("a failing gh lookup: hidden", async () => {
    install(home.path);
    expect(await access(home.path, async () => { throw new Error("boom"); }).visible()).toBe(false);
  });

  test("no owner configured: hidden even for a logged-in user", async () => {
    install(home.path);
    expect(await access(home.path, async () => "barnuri", {}).visible()).toBe(false);
  });

  test("the owner can come from the sandbox-owner file", async () => {
    install(home.path);
    writeFileSync(join(home.path, OWNER_FILE), "barnuri\n");
    expect(await access(home.path, async () => "barnuri", {}).visible()).toBe(true);
  });

  test("a registered source with its token shows without a gh login", async () => {
    install(home.path);
    expect(await access(home.path, async () => null, { [TOKEN_VARIABLE]: "secret" }).visible()).toBe(true);
  });

  test("the login is cached for 60 s, then read again", async () => {
    install(home.path);
    let reads = 0;
    let clock = 1_000;
    const subject = access(home.path, async () => { reads += 1; return "barnuri"; }, undefined, () => clock);
    await subject.visible();
    await subject.visible();
    expect(reads).toBe(1);
    clock += 61_000;
    await subject.visible();
    expect(reads).toBe(2);
  });

  test("a failed lookup is cached briefly so the next request does not spawn gh again", async () => {
    install(home.path);
    let reads = 0;
    let clock = 1_000;
    const subject = access(home.path, async () => { reads += 1; return null; }, undefined, () => clock);
    await subject.visible();
    await subject.visible();
    expect(reads).toBe(1);
    clock += 16_000;
    await subject.visible();
    expect(reads).toBe(2);
  });
});

describe("/api/sandbox and /api/capabilities", () => {
  function serverFor(login: LoginReader, installed: boolean, env: Record<string, string | undefined> = { [OWNER_ENV_VARIABLE]: "barnuri" }) {
    let real: SandboxAccess | null = null;
    const srv = startTestServer({ sandboxAccess: { visible: () => (real as SandboxAccess).visible(), owner: () => (real as SandboxAccess).owner() } });
    if (installed) install(srv.home.path);
    real = access(srv.home.path, login, env);
    return srv;
  }

  test("owner: capabilities true and the API is reachable (503, no token on this server)", async () => {
    const srv = serverFor(async () => "barnuri", true);
    try {
      expect(await (await srv.api("/api/capabilities")).json()).toEqual({ sandbox: true, sandboxInstall: true });
      expect((await srv.api("/api/sandbox/tasks")).status).toBe(503);
    } finally {
      srv.stop();
    }
  });

  test("another user: capabilities false and every sandbox route answers 404 like an undeclared path", async () => {
    const srv = serverFor(async () => "someone-else", true);
    try {
      expect(await (await srv.api("/api/capabilities")).json()).toEqual({ sandbox: false, sandboxInstall: false });
      const missing = await srv.api("/api/does-not-exist");
      for (const [path, method] of [["/api/sandbox/tasks", "GET"], ["/api/sandbox/tasks/t-1", "GET"], ["/api/sandbox/tasks/t-1/events", "GET"], ["/api/sandbox/chat", "POST"], ["/api/sandbox/tasks", "POST"]] as const) {
        const res = await srv.api(path, { method, ...(method === "POST" ? { headers: { "Content-Type": "application/json" }, body: "{}" } : {}) });
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual(await missing.clone().json());
      }
    } finally {
      srv.stop();
    }
  });

  test("not installed: section hidden, owner may still install", async () => {
    const srv = serverFor(async () => "barnuri", false);
    try {
      expect(await (await srv.api("/api/capabilities")).json()).toEqual({ sandbox: false, sandboxInstall: true });
      expect((await srv.api("/api/sandbox/tasks")).status).toBe(404);
    } finally {
      srv.stop();
    }
  });

  test("no gh login: hidden", async () => {
    const srv = serverFor(async () => null, true);
    try {
      expect((await srv.api("/api/sandbox/tasks")).status).toBe(404);
    } finally {
      srv.stop();
    }
  });

  test("an unauthenticated request still gets 401, as on every API route", async () => {
    const srv = serverFor(async () => "someone-else", true);
    try {
      expect((await srv.api("/api/sandbox/tasks", {}, false)).status).toBe(401);
    } finally {
      srv.stop();
    }
  });
});
