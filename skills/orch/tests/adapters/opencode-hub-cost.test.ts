import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { hubApi } from "../../core/adapters/hub";
import { hubModelList, opencodeSmartAutoConfig, orchHubModelEntry, parseTarget } from "../../core/adapters/spawn";
import type { HubModel } from "../../core/commands/hub-models";
import { autoCleanup, tempDir } from "../helpers";

autoCleanup();

const MAI: HubModel = {
  id: "copilot/mai-code-2",
  context_window: 200000,
  max_output_tokens: 128000,
  llm_hub_price: { input_usd_per_1m: 0.5, output_usd_per_1m: 2.5, cache_read_usd_per_1m: 0.025, cache_write_usd_per_1m: 0.5 },
};

let calls = 0;
let answer: () => Response = () => Response.json({ data: [MAI] });
const hub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
  if (new URL(req.url).pathname !== "/v1/models") return new Response("not found", { status: 404 });
  calls += 1;
  return answer();
} });
afterAll(() => void hub.stop(true));

const routeEnv = (v1: string): Record<string, string> => ({
  ORCH_SMART_AUTO_HUB_ROUTE: "1",
  ORCH_RUN_ID: "r1",
  ORCH_NODE_ID: "n1",
  ORCH_NODE_ATTEMPT: "1",
  LLM_HUB_V1_URL: v1,
});

test("a hub model with a price gets the hub's cost and limits in the orch-llm-hub entry", async () => {
  const e = routeEnv("http://hub.invalid/v1");
  const args = ["-m", "llm-hub/copilot/mai-code-2"];
  expect(await opencodeSmartAutoConfig(e, args, async () => [MAI])).toBe(true);
  const entry = JSON.parse(e.OPENCODE_CONFIG_CONTENT!).provider["orch-llm-hub"].models["copilot/mai-code-2"];
  expect(entry).toEqual({
    id: "copilot/mai-code-2",
    limit: { context: 200000, output: 128000 },
    cost: { input: 0.5, output: 2.5, cache_read: 0.025, cache_write: 0.5 },
  });
  expect(args).toEqual(["-m", "orch-llm-hub/copilot/mai-code-2"]);
});

test("hub route forwards the task data policy header", async () => {
  const e = routeEnv("http://hub.invalid/v1");
  e.ORCH_TASK_DATA_POLICY = "no-train";
  expect(await opencodeSmartAutoConfig(e, ["-m", "llm-hub/copilot/mai-code-2"], async () => [MAI])).toBe(true);
  expect(JSON.parse(e.OPENCODE_CONFIG_CONTENT!).provider["orch-llm-hub"].options.headers["X-LLM-Hub-Data-Policy"]).toBe("no-train");
});

test("hub route accepts the deprecated ORCH_POLICY alias", async () => {
  const e = routeEnv("http://hub.invalid/v1");
  e.ORCH_POLICY = "no-train";
  expect(await opencodeSmartAutoConfig(e, ["-m", "llm-hub/copilot/mai-code-2"], async () => [MAI])).toBe(true);
  expect(JSON.parse(e.OPENCODE_CONFIG_CONTENT!).provider["orch-llm-hub"].options.headers["X-LLM-Hub-Data-Policy"]).toBe("no-train");
});

test("start parsing extracts the task data policy without forwarding its flag", async () => {
  const target = await parseTarget("start", ["--profile", "opencode-hub", "Fix it", "--task-id", "task-1", "--data-policy", "no-train"]);
  expect(target).toMatchObject({ dataPolicy: "no-train", rest: ["--task-id", "task-1"] });
});

test("hub API sends the task data policy header to llm-hub", async () => {
  let received: string | null = null;
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
    received = request.headers.get("X-LLM-Hub-Data-Policy");
    return Response.json({ ok: true });
  } });
  try {
    await hubApi({ LLM_HUB_URL: server.url.toString(), ORCH_TASK_DATA_POLICY: "no-train" }, "GET", "/healthz");
    expect(received).toBe("no-train");
  } finally {
    server.stop(true);
  }
});

test("a missing catalog or a failed catalog load keeps the default entry", async () => {
  const unchanged = { id: "copilot/mai-code-2", limit: { context: 131072, output: 32768 } };
  for (const load of [async () => null, async () => { throw new Error("down"); }]) {
    const e = routeEnv("http://hub.invalid/v1");
    expect(await opencodeSmartAutoConfig(e, ["-m", "llm-hub/copilot/mai-code-2"], load)).toBe(true);
    expect(JSON.parse(e.OPENCODE_CONFIG_CONTENT!).provider["orch-llm-hub"].models["copilot/mai-code-2"]).toEqual(unchanged);
  }
  expect(orchHubModelEntry("x", [{ id: "x" }])).toEqual({ id: "x", limit: { context: 131072, output: 32768 } });
});

test("hubModelList fetches once, serves the cache for an hour and falls back to it when the hub fails", async () => {
  const home = tempDir();
  const e = { LLM_HUB_V1_URL: `http://127.0.0.1:${hub.port}/v1`, LLM_HUB_KEY: "k" };
  calls = 0;
  answer = () => Response.json({ data: [MAI] });
  expect(await hubModelList(e, home, 1_000)).toEqual([MAI]);
  expect(await hubModelList(e, home, 2_000)).toEqual([MAI]);
  expect(calls).toBe(1);
  answer = () => new Response("boom", { status: 500 });
  expect(await hubModelList(e, home, 1_000 + 3_600_000)).toEqual([MAI]);
  expect(calls).toBe(2);
});

test("hubModelList returns null without a hub URL, or when the hub fails and no cache exists", async () => {
  const home = tempDir();
  expect(await hubModelList({}, home)).toBeNull();
  answer = () => new Response("boom", { status: 500 });
  expect(await hubModelList({ LLM_HUB_V1_URL: `http://127.0.0.1:${hub.port}/v1` }, home)).toBeNull();
  expect(await hubModelList({ LLM_HUB_V1_URL: "http://127.0.0.1:1/v1" }, join(home, "other"))).toBeNull();
});

test("reject bare aliases and confirmed misses, not native routes", async () => {
  const e = routeEnv("http://hub.invalid/v1");
  for (const id of ["hub-free-auto", "llm-hub/hub-free-auto", "hub/", "free/auto"]) {
    const args = ["-m", id];
    await expect(opencodeSmartAutoConfig(e, args, async () => [MAI])).rejects.toThrow("invalid hub model");
    expect(args).toEqual(["-m", id]);
    expect(e.OPENCODE_CONFIG_CONTENT).toBeUndefined();
  }
  e.ORCH_SMART_AUTO_HUB_ROUTE = "0";
  expect(await opencodeSmartAutoConfig(e, ["-m", "native"], async () => [MAI])).toBe(false);
});

test("a cached miss requires confirmation, and a stale listing cannot block a valid route offline", async () => {
  const home = tempDir();
  const e = routeEnv(`http://127.0.0.1:${hub.port}/v1`);
  answer = () => Response.json({ data: [MAI] });
  expect(await hubModelList(e, home, 1)).toEqual([MAI]);
  const id = "local/new/model";
  answer = () => Response.json({ data: [{ id }] });
  expect(await hubModelList(e, home, 2, id)).toEqual([{ id }]);
  answer = () => new Response("down", { status: 503 });
  expect(await hubModelList(e, home, 4_000_000, MAI.id)).toBeNull();
  expect(await hubModelList(e, home, 4_000_000)).toEqual([{ id }]);
  answer = () => Response.json({ error: "not a catalog" });
  expect(await hubModelList(e, home, 4_000_001, MAI.id)).toBeNull();
});

test("a route the hub lists only as its [1m] tier is accepted under its base id", async () => {
  const e = routeEnv("http://hub.invalid/v1");
  const id = "openrouter-free/z-ai/glm-5.3:free";
  expect(await opencodeSmartAutoConfig(e, ["-m", `llm-hub/${id}`], async () => [{ id: `${id}[1m]` }])).toBe(true);
  await expect(opencodeSmartAutoConfig(routeEnv("http://hub.invalid/v1"), ["-m", "llm-hub/other/x"], async () => [{ id: `${id}[1m]` }])).rejects.toThrow("not listed by the hub");
});
