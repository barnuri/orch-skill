import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { autoCleanup, orch, pathWithout, seedHome } from "../helpers";
import { BATCH2_IDS, droidCommand, kimiCommand, lettaCommand, miniCommand, openhandsCommand, qwenCommand } from "../../core/adapters/batch2.ts";

autoCleanup();
setDefaultTimeout(120_000);

const BINARY: Record<string, string> = { mini: "mini" };

describe("batch-2 adapters", () => {
  for (const id of BATCH2_IDS) {
    const binary = BINARY[id] ?? id;
    test(`${id}: missing binary returns 127`, () => {
      const r = orch(seedHome(), { ORCH_BIN_DIRS: "", PATH: pathWithout(binary) })("run", id, "hi");
      expect(r.rc).toBe(127);
      expect(r.err).toContain(`${binary} not found on PATH`);
    });
    test(`${id}: dispatch and registry accept it`, async () => {
      const { VALID_HARNESSES } = await import("../../core/commands/dispatch.ts");
      expect(VALID_HARNESSES).toContain(id);
      const { harnessListJson } = await import("../../core/adapters/harness.ts");
      const r = await harnessListJson({ ORCH_BIN_DIRS: "", PATH: "" });
      expect(r.harnesses.find((h: { id: string }) => h.id === id)).toMatchObject({ binary, wired: true });
    });
  }

  test("droid: exec json, resume and model flag", () => {
    const c = droidCommand("hi", ["--model", "custom:hub-0"], { ORCH_RESUME_SESSION: "s1" });
    expect(c.argv).toEqual(["exec", "-o", "json", "--auto", "high", "-s", "s1", "-m", "custom:hub-0", "hi"]);
    expect(c.transformOutput!('{"result":"ok","session_id":"s1"}')).toBe("ok");
  });
  test("qwen: hub env and result event", () => {
    const env: Record<string, string> = { LLM_HUB_V1_URL: "http://h/v1" };
    const c = qwenCommand("hi", ["--model", "m1"], env);
    expect(env.OPENAI_BASE_URL).toBe("http://h/v1");
    expect(env.OPENAI_MODEL).toBe("m1");
    expect(c.transformOutput!('[{"type":"system"},{"type":"result","result":"done","session_id":"q"}]')).toBe("done");
  });
  test("kimi: hub env, last assistant line without tool calls", () => {
    const env: Record<string, string> = { LLM_HUB_V1_URL: "http://h/v1" };
    const c = kimiCommand("hi", [], env);
    expect(env.KIMI_MODEL_BASE_URL).toBe("http://h/v1");
    const out = ['{"role":"assistant","content":"x","tool_calls":[{}]}', '{"role":"assistant","content":"final"}', '{"type":"session.resume_hint","session_id":"k"}'].join("\n");
    expect(c.transformOutput!(out)).toBe("final");
  });
  test("mini and openhands: hub env", () => {
    const e1: Record<string, string> = { LLM_HUB_V1_URL: "http://h/v1" };
    expect(miniCommand("t", ["--model", "m"], e1).argv).toEqual(["-t", "t", "-y"]);
    expect(e1.MSWEA_MODEL_NAME).toBe("openai/m");
    const e2: Record<string, string> = { LLM_HUB_V1_URL: "http://h/v1" };
    expect(openhandsCommand("t", [], e2).argv).toContain("--override-with-envs");
    expect(e2.LLM_MODEL).toBe("openai/hub/smart-auto-balance");
  });
  test("letta: result field", () => {
    expect(lettaCommand("p", [], {}).transformOutput!('{"type":"result","result":"hello","conversation_id":"c"}')).toBe("hello");
  });
});
