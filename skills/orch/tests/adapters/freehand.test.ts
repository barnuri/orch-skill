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

describe("trustFreehandFolder", () => {
  const { mkdtempSync, mkdirSync, writeFileSync: wf, readFileSync: rf, rmSync } = require("node:fs");
  const { tmpdir } = require("node:os");
  const { join } = require("node:path");
  const { trustFreehandFolder } = require("../../core/adapters/freehand.ts");

  test("adds the folder, keeps other keys, is idempotent", () => {
    const home = mkdtempSync(join(tmpdir(), "fh-home-"));
    const cwd = mkdtempSync(join(tmpdir(), "fh-cwd-"));
    mkdirSync(join(home, ".freehand"));
    const file = join(home, ".freehand", "config.json");
    wf(file, JSON.stringify({ model: "m", projects: { "/other": "trusted" } }));
    expect(trustFreehandFolder(cwd, { HOME: home })).toBe(true);
    const cfg = JSON.parse(rf(file, "utf8"));
    expect(cfg.model).toBe("m");
    expect(cfg.projects["/other"]).toBe("trusted");
    expect(Object.values(cfg.projects).filter((v) => v === "trusted").length).toBe(2);
    expect(trustFreehandFolder(cwd, { HOME: home })).toBe(false);
    rmSync(home, { recursive: true });
    rmSync(cwd, { recursive: true });
  });

  test("does nothing without a config file", () => {
    const home = mkdtempSync(join(tmpdir(), "fh-home-"));
    expect(trustFreehandFolder(home, { HOME: home })).toBe(false);
    rmSync(home, { recursive: true });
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
});
