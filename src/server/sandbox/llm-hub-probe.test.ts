import { afterEach, describe, expect, test } from "bun:test";

import { LlmHubProbe, restartCommand } from "./llm-hub-probe";

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function fakeHub(handler: (req: Request) => Response): number {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: handler });
  servers.push(server);
  return server.port as number;
}
const probeOn = (port: number) => new LlmHubProbe({ env: { ORCH_SANDBOX_HUB_PORT: String(port) }, platform: "darwin", uid: () => 501 });
const html = (): Response => new Response("<!doctype html><title>llm-hub</title>", { headers: { "content-type": "text/html" } });

describe("LlmHubProbe", () => {
  test("ready: the UI answers and the model count comes from /v1/models", async () => {
    const port = fakeHub((req) => (new URL(req.url).pathname === "/v1/models" ? Response.json({ data: [{ id: "a" }, { id: "b" }, { id: "c" }] }) : html()));
    expect(await probeOn(port).probe()).toEqual({ state: "ready", url: `http://127.0.0.1:${port}`, models: 3, message: "", fix: "" });
  });

  test("ready with an unreadable model list reports models null, not zero", async () => {
    const port = fakeHub((req) => (new URL(req.url).pathname === "/v1/models" ? new Response("no", { status: 500 }) : html()));
    expect((await probeOn(port).probe()).models).toBeNull();
  });

  test("forward_down: nothing listens, the fix is the exact restart command", async () => {
    const port = fakeHub(() => html());
    servers.pop()?.stop(true);
    const result = await probeOn(port).probe();
    expect(result.state).toBe("forward_down");
    expect(result.fix).toBe("launchctl kickstart -k gui/501/com.barnuri.agent-sandbox");
    expect(result.models).toBeNull();
  });

  test("cluster_down: the forward accepts but the hub answers 5xx", async () => {
    const port = fakeHub(() => new Response("upstream gone", { status: 502 }));
    const result = await probeOn(port).probe();
    expect(result.state).toBe("cluster_down");
    expect(result.fix).not.toBe("");
  });

  test("ui_disabled: the hub answers but serves no HTML UI", async () => {
    const port = fakeHub(() => new Response("not found", { status: 404 }));
    const result = await probeOn(port).probe();
    expect(result.state).toBe("ui_disabled");
    expect(result.message).toContain("LLM_HUB_HEADLESS");
  });

  test("defaults to 127.0.0.1:6742 and ignores a bad port variable", () => {
    expect(new LlmHubProbe({ env: {} }).url()).toBe("http://127.0.0.1:6742");
    expect(new LlmHubProbe({ env: { ORCH_SANDBOX_HUB_PORT: "x" } }).url()).toBe("http://127.0.0.1:6742");
  });

  test("restart command per platform", () => {
    expect(restartCommand("linux", 1000)).toBe("systemctl --user restart agent-sandbox.service");
  });
});
