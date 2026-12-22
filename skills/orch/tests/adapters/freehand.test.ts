import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { autoCleanup, fakeBin, orch, pathWithout, seedHome } from "../helpers";
import { freehandCommand, freehandRefusal, freehandResult, freehandSessionId } from "../../core/adapters/freehand.ts";
import { join } from "node:path";

autoCleanup();
setDefaultTimeout(120_000);

const inContainer = { ORCH_FREEHAND_CONTAINER: "1" };
const joined = (value: string) => value.trim().split("\n").filter(Boolean).join(" ");

describe("Freehand adapter", () => {
  test("refuses to run on a host without the container flag", () => {
    const bin = fakeBin({ freehand: `echo ran` });
    const result = orch(seedHome(), { PATH: `${bin}:${process.env.PATH}`, ORCH_FREEHAND_CONTAINER: "" })("run", "freehand", "hi");
    expect(result.rc).toBe(126);
    expect(result.err).toContain("runs only inside a container");
    expect(result.out).not.toContain("ran");
  });

  test("a missing binary returns the contract exit code inside a container", () => {
    const result = orch(seedHome(), { ...inContainer, ORCH_BIN_DIRS: "", PATH: pathWithout("freehand") })("run", "freehand", "hi");
    expect(result.rc).toBe(127);
    expect(result.err).toContain("freehand not found on PATH");
  });

  test("runs `freehand -p <task> --json` and prints only the final summary", () => {
    const events = [
      `{"type":"session","schema":1,"id":"s1"}`,
      `{"type":"text","delta":"x"}`,
      `{"type":"result","status":"ok","summary":"all done","session":"s1","model":"m","usage":{"input_tokens":3}}`,
    ];
    const bin = fakeBin({ freehand: `cat <<'EOF'\n${events.join("\n")}\nEOF` });
    const run = orch(seedHome(), { ...inContainer, PATH: `${bin}:${process.env.PATH}` });
    const result = run("run", "freehand", "fix it");
    expect(result.rc).toBe(0);
    expect(result.out.trim()).toBe("all done");
  });

  test("passes the exit code through", () => {
    const bin = fakeBin({ freehand: `exit 1` });
    const run = orch(seedHome(), { ...inContainer, PATH: `${bin}:${process.env.PATH}` });
    expect(run("run", "freehand", "fix it").rc).toBe(1);
  });

  test("command shape: task, json, hub provider, pass-through args", () => {
    const env = { ...inContainer, LLM_HUB_V1_URL: "http://hub/v1" };
    const command = freehandCommand("fix it", ["--model", "m", "-c"], env);
    expect(command.binary).toBe("freehand");
    expect(command.argv).toEqual(["-p", "fix it", "--json", "--provider", "openai-chat", "--api-base", "http://hub/v1", "--api-key-env", "LLM_HUB_KEY", "--model", "m", "-c"]);
    expect(env).toMatchObject({ LLM_HUB_KEY: "llm-hub" });
  });

  test("no hub arguments without a hub, or when the caller names a provider", () => {
    expect(freehandCommand("t", [], inContainer).argv).toEqual(["-p", "t", "--json"]);
    const argv = freehandCommand("t", ["--provider", "anthropic"], { LLM_HUB_V1_URL: "http://hub/v1" }).argv;
    expect(argv).toEqual(["-p", "t", "--json", "--provider", "anthropic"]);
  });

  test("resume session and effort come from the env; caller flags win", () => {
    const env = { ORCH_RESUME_SESSION: "abc123", ORCH_CHAT_EFFORT: "high" };
    expect(freehandCommand("t", [], env).argv).toEqual(["-p", "t", "--json", "--resume", "abc123", "--effort", "high"]);
    expect(freehandCommand("t", ["--effort", "low", "-c"], env).argv).toEqual(["-p", "t", "--json", "--effort", "low", "-c"]);
    expect(freehandCommand("t", [], { ORCH_CHAT_EFFORT: "ultra" }).argv).toEqual(["-p", "t", "--json"]);
    expect(freehandCommand("t", [], { ORCH_RESUME_SESSION: "/home/u/.freehand/sessions/20261215-193208-80b77a" }).argv).toEqual(["-p", "t", "--json", "--resume", "20261215-193208-80b77a"]);
    expect(freehandSessionId("C:\\u\\.freehand\\sessions\\abc")).toBe("abc");
  });

  test("refusal depends only on the container flag", () => {
    expect(freehandRefusal({})).toContain("ORCH_FREEHAND_CONTAINER=1");
    expect(freehandRefusal({ ORCH_FREEHAND_CONTAINER: "0" })).not.toBeNull();
    expect(freehandRefusal(inContainer)).toBeNull();
  });

  test("the result event carries summary, model and usage; text without one is kept", () => {
    const result = freehandResult(`junk\n{"type":"result","status":"ok","summary":"s","model":"m","usage":{"a":1}}\n`);
    expect(result).toMatchObject({ summary: "s", model: "m", usage: { a: 1 } });
    expect(freehandResult("plain text")).toBeNull();
    const command = freehandCommand("t", [], inContainer);
    expect(command.transformOutput?.("plain text")).toBe("plain text");
  });

  test("profile models become --model and the hub profile reaches the hub", async () => {
    const home = seedHome();
    const bin = fakeBin({ freehand: `printf '%s\\n' "$@"` });
    const run = orch(home, { ...inContainer, PATH: `${bin}:${process.env.PATH}`, LLM_HUB_URL: "http://hub" });
    const out = joined(run("run", "--profile", "freehand-hub", "fix it").out);
    expect(out).toContain("-p fix it --json --provider openai-chat --api-base http://hub/v1 --api-key-env LLM_HUB_KEY --model copilot/claude-opus-5-5");
  });

  test("registry reports Freehand as wired and the templates mark it high risk and runs-only", async () => {
    const { harnessListJson } = await import("../../core/adapters/harness.ts");
    const result = await harnessListJson({ ORCH_BIN_DIRS: "", PATH: "" });
    const entry = result.harnesses.find((item: { id: string }) => item.id === "freehand");
    expect(entry.wired).toBeTrue();
    const doc = await Bun.file(join(import.meta.dir, "../../templates/profiles.json")).json();
    for (const name of ["freehand-hub", "freehand"]) {
      expect(doc.profiles[name]).toMatchObject({ harness: "freehand", risk: "high", usage: ["runs"] });
      expect(doc.profiles[name].avoid_for).toEqual(expect.arrayContaining(["free-models", "host-run"]));
    }
    const { VALID_HARNESSES } = await import("../../core/commands/dispatch.ts");
    expect(VALID_HARNESSES).toContain("freehand");
  });
});
describe("freehandLive", () => {
  const { freehandLive } = require("../../core/adapters/freehand.ts");
  test("joins text deltas and shows tool calls while the stream arrives", () => {
    const live = freehandLive();
    const ev = (o: object) => JSON.stringify(o) + "\n";
    expect(live(ev({ type: "text", delta: "Hel" }) + ev({ type: "text", delta: "lo" }))).toEqual([]);
    const lines = live(ev({ type: "tool_start", name: "bash", args: { command: "ls" } }) + ev({ type: "tool_end", name: "bash", result: "a\nb" }));
    expect(lines).toEqual(["▸ Hello", "$ bash: ls", "  a b"]);
  });
  test("splits an event across chunks and ends with usage", () => {
    const live = freehandLive();
    const e = JSON.stringify({ type: "result", status: "done", summary: "x", usage: { model_calls: 2, tool_calls: 1, input_tokens: 10, output_tokens: 3 } });
    expect(live(e.slice(0, 20))).toEqual([]);
    expect(live(e.slice(20) + "\n")).toEqual(["done (done): 2 model calls, 1 tool calls, 10 in, 3 out"]);
  });
  test("renders typed tool results, retry and terminal error without replaying cumulative usage", () => {
    const stream = [
      { type: "tool_end", exit_code: 137, duration_s: 2, killed: true, result: "stopped" },
      { type: "retry", reason_code: "transport_error", attempt: 2, wait_s: 4 },
      { type: "result", status: "error", error_code: "session_busy", usage: { model_calls: 10 }, run_usage: { model_calls: 1 } },
    ].map((event) => JSON.stringify(event)).join("\n");
    expect(freehandLive()(stream + "\n")).toEqual([
      "  [Exit code 137, killed, 2s] stopped",
      "retry 2 (transport_error) in 4s",
      "FreeHand error: session_busy",
      "done (error): 1 model calls, 0 tool calls, 0 in, 0 out",
    ]);
  });
});

describe("Freehand usage and llm-hub session", () => {
  const { freehandUsage, freehandHubSession, hubSessionCost, hubSessionId, FREEHAND_HUB_SESSION_VAR } = require("../../core/adapters/freehand.ts");
  const { mkdirSync, readFileSync, existsSync } = require("node:fs");
  const { tempDir } = require("../helpers");
  const result = (usage: object, model = "copilot/claude-sonnet-5-5") =>
    JSON.stringify({ type: "result", status: "done", summary: "s", session: "/x/s1", model, usage }) + "\n";
  const u = { model_calls: 3, tool_calls: 2, input_tokens: 1000, cached_tokens: 700, cache_write_tokens: 100, output_tokens: 50 };
  const tokens = { input_tokens: 200, output_tokens: 50, cache_read_tokens: 700, cache_creation_tokens: 100 };
  const serve = (handler: (url: URL) => Response) => Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => handler(new URL(req.url)) });

  test("session id is the job id cut to the hub charset and 128 chars", () => {
    expect(hubSessionId("/h/jobs/20261217083026-ses_abc-1-2")).toBe("20261217083026-ses_abc-1-2");
    expect(hubSessionId("/h/jobs/a b:c")).toBe("a_b_c");
    expect(hubSessionId(`/j/${"x".repeat(200)}`)).toHaveLength(128);
    expect(hubSessionId(undefined)).toBe("");
  });

  test("resumed jobs charge only the invocation and preserve a zero delta", async () => {
    const start = '{"type":"session","resumed":true}\n';
    const env = { [FREEHAND_HUB_SESSION_VAR]: "new-job" };
    const deps = { sessionCost: async () => 0 };
    expect(await freehandUsage(start + result(u), env, deps)).toMatchObject({ cost_basis: "unknown", usage_scope: "session", session_usage: u, usd: 0, ...tokens });
    const withCost = await freehandUsage(start + result({ ...u, cost_usd: 0.186 }), env, deps);
    expect(withCost).toMatchObject({ usd: 0.186, ...tokens });
    expect(withCost && "usd" in withCost).toBe(true);
    const stream = (run_usage: object) => JSON.stringify({ type: "result", usage: { ...u, cost_usd: 9 }, run_usage });
    expect(await freehandUsage(start + stream({ ...u, cost_usd: 0.5 }), env, deps)).toMatchObject({ ...tokens, usd: 0.5 });
    expect(await freehandUsage(stream({ ...u, cost_usd: 0.5 }), {})).toMatchObject({ ...tokens, usd: 0.5 });
    expect(await freehandUsage(stream({ input_tokens: 0, cost_usd: 0 }), {})).toMatchObject({ usd: 0, input_tokens: 0 });
  });

  test("source order: llm-hub session, FreeHand cost_usd, hub catalog price, unknown", async () => {
    const env = { LLM_HUB_V1_URL: "http://hub/v1", [FREEHAND_HUB_SESSION_VAR]: "job1" };
    const price = async () => ({ input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 });
    const hub = await freehandUsage(result({ ...u, cost_usd: 0.9 }), env, { sessionCost: async (s: string) => (s === "job1" ? 0.42 : null), price });
    expect(hub).toEqual({ usd: 0.42, cost_basis: "llm-hub", ...tokens, models: [{ model: "copilot/claude-sonnet-5-5", usd: 0.42, ...tokens }] });
    const fh = await freehandUsage(result({ ...u, cost_usd: 0.9 }), env, { sessionCost: async () => null, price });
    expect([fh.usd, fh.cost_basis]).toEqual([0.9, "freehand"]);
    const cat = await freehandUsage(result({ ...u, cost_usd: 0 }), env, { sessionCost: async () => null, price });
    expect(cat.cost_basis).toBe("hub-catalog");
    expect(cat.usd).toBeCloseTo((200 * 3 + 50 * 15 + 700 * 0.3 + 100 * 3.75) / 1e6, 12);
    const none = await freehandUsage(result(u), env, { sessionCost: async () => { throw new Error("down"); }, price: async () => null });
    expect([none.usd, none.cost_basis, none.input_tokens]).toEqual([0, "unknown", 200]);
    expect(await freehandUsage("no result here", env)).toBeNull();
  });

  test("hub catalog price comes from the hub model list", async () => {
    const server = serve((url) => url.pathname === "/v1/models"
      ? Response.json({ data: [{ id: "copilot/claude-sonnet-5-5", llm_hub_price: { input_usd_per_1m: 2, output_usd_per_1m: 10 } }] })
      : new Response("no", { status: 404 }));
    try {
      const env = { LLM_HUB_V1_URL: `http://127.0.0.1:${server.port}/v1`, HARNESS_ORCH_HOME: tempDir("orch-fh-home-") };
      const got = await freehandUsage(result({ input_tokens: 1000, output_tokens: 100 }), env);
      expect(got.cost_basis).toBe("hub-catalog");
      expect(got.usd).toBeCloseTo((1000 * 2 + 100 * 10) / 1e6, 12);
    } finally { server.stop(true); }
  });

  test("probe: a hub with session paths gets /s/<sid>/v1 and the sid in the job dir; an old hub keeps the plain URL", async () => {
    const hits: string[] = [];
    const server = serve((url) => {
      hits.push(url.pathname);
      if (url.pathname === "/s/job-1/v1/models") return Response.json({ data: [] });
      if (url.pathname === "/api/sessions/by-id/job-1") return Response.json({ summary: { cost_usd: 0.25 } });
      return new Response("not found", { status: 404 });
    });
    try {
      const jobDir = join(tempDir("orch-fh-"), "job-1");
      mkdirSync(jobDir);
      const env: Record<string, string> = { LLM_HUB_V1_URL: `http://127.0.0.1:${server.port}/v1`, ORCH_JOB_DIR: jobDir };
      expect(await freehandHubSession(env)).toBe("job-1");
      expect(readFileSync(join(jobDir, "hub_session"), "utf8").trim()).toBe("job-1");
      expect(freehandCommand("t", [], env).argv).toContain(`http://127.0.0.1:${server.port}/s/job-1/v1`);
      expect(await hubSessionCost(env, "job-1")).toBe(0.25);
      expect(await hubSessionCost(env, "other")).toBeNull();
      const usage = await freehandUsage(result(u), env);
      expect([usage.usd, usage.cost_basis]).toEqual([0.25, "llm-hub"]);

      const oldDir = join(tempDir("orch-fh-"), "job-2");
      mkdirSync(oldDir);
      const old: Record<string, string> = { LLM_HUB_V1_URL: `http://127.0.0.1:${server.port}/v1`, ORCH_JOB_DIR: oldDir };
      expect(await freehandHubSession(old)).toBeNull();
      expect(existsSync(join(oldDir, "hub_session"))).toBeFalse();
      expect(freehandCommand("t", [], old).argv).toContain(`http://127.0.0.1:${server.port}/v1`);
    } finally { server.stop(true); }
    expect(await freehandHubSession({ LLM_HUB_V1_URL: "http://127.0.0.1:1/v1", ORCH_JOB_DIR: "/x/job-3" }, 500)).toBeNull();
  });

  test("probe: a hub that answers the session path with its web UI (200 HTML) keeps the plain URL", async () => {
    const server = serve(() => new Response("<!doctype html><html></html>", { headers: { "content-type": "text/html" } }));
    try {
      const jobDir = join(tempDir("orch-fh-"), "job-4");
      mkdirSync(jobDir);
      const env: Record<string, string> = { LLM_HUB_V1_URL: `http://127.0.0.1:${server.port}/v1`, ORCH_JOB_DIR: jobDir };
      expect(await freehandHubSession(env)).toBeNull();
      expect(existsSync(join(jobDir, "hub_session"))).toBeFalse();
      expect(freehandCommand("t", [], env).argv).toContain(`http://127.0.0.1:${server.port}/v1`);
    } finally { server.stop(true); }
  });

  test("a run writes usage.json to the job dir; a run without usage writes none", () => {
    const jobDir = tempDir("orch-fh-job-");
    const events = `{"type":"result","status":"done","summary":"ok","model":"m","usage":{"input_tokens":1406237,"cached_tokens":1300000,"cache_write_tokens":0,"output_tokens":10481,"cost_usd":1.5}}`;
    const bin = fakeBin({ freehand: `cat <<'EOF'\n${events}\nEOF` });
    const run = orch(seedHome(), { ...inContainer, PATH: `${bin}:${process.env.PATH}`, ORCH_JOB_DIR: jobDir, LLM_HUB_URL: "", LLM_HUB_V1_URL: "" });
    expect(run("run", "freehand", "fix it").out.trim()).toBe("ok");
    const usage = JSON.parse(readFileSync(join(jobDir, "usage.json"), "utf8"));
    expect(usage).toMatchObject({ usd: 1.5, cost_basis: "freehand", input_tokens: 106237, cache_read_tokens: 1300000, output_tokens: 10481 });
    const bare = tempDir("orch-fh-job-");
    const plain = orch(seedHome(), { ...inContainer, PATH: `${fakeBin({ freehand: "echo hi" })}:${process.env.PATH}`, ORCH_JOB_DIR: bare });
    expect(plain("run", "freehand", "x").rc).toBe(0);
    expect(existsSync(join(bare, "usage.json"))).toBeFalse();
  });
});
