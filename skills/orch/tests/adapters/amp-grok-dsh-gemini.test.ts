import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { autoCleanup, fakeBin, orch, pathWithout, seedHome } from "../helpers";
import { ampCommand, ampResult, ampThreadId } from "../../core/adapters/amp.ts";
import { grokCommand, grokResponse, grokSessionId } from "../../core/adapters/grok.ts";
import { dshAnswer, dshCommand, dshSessionId } from "../../core/adapters/dsh.ts";
import { geminiCommand, geminiResponse } from "../../core/adapters/gemini.ts";

autoCleanup();
setDefaultTimeout(120_000);

const joined = (value: string) => value.trim().split("\n").filter(Boolean).join(" ");
const CASES = [["amp", "amp"], ["grok", "grok"], ["dsh", "dsh"], ["gemini", "gemini"]] as const;

describe("amp, grok, dsh and gemini adapters", () => {
  for (const [id, binary] of CASES) {
    test(`${id}: missing binary returns the contract exit code`, () => {
      const result = orch(seedHome(), { ORCH_BIN_DIRS: "", PATH: pathWithout(binary) })("run", id, "hi");
      expect(result.rc).toBe(127);
      expect(result.err).toContain(`${binary} not found on PATH`);
    });
    test(`${id}: dispatch and the registry accept it`, async () => {
      const { VALID_HARNESSES } = await import("../../core/commands/dispatch.ts");
      expect(VALID_HARNESSES).toContain(id);
      const { harnessListJson } = await import("../../core/adapters/harness.ts");
      const result = await harnessListJson({ ORCH_BIN_DIRS: "", PATH: "" });
      expect(result.harnesses.find((h: { id: string }) => h.id === id)).toMatchObject({ binary, wired: true });
    });
  }

  test("amp: execute mode with stream-json, pass-through argv, answer from the result message", () => {
    const stream = [
      '{"type":"system","subtype":"init","session_id":"T-abc"}',
      '{"type":"result","subtype":"success","is_error":false,"result":"8","session_id":"T-abc"}',
    ].join("\n");
    const bin = fakeBin({ amp: `if [ "$1" = "-x" ]; then printf '%s\n' '${stream.split("\n").join("' '")}'; fi` });
    const run = orch(seedHome(), { PATH: `${bin}:${process.env.PATH}` });
    expect(run("run", "amp", "2+2", "--dangerously-allow-all").out.trim()).toBe("8");
  });

  test("amp: result parsing, thread id, resume and failure", () => {
    const failed = '{"type":"result","subtype":"error","is_error":true,"result":"boom","session_id":"T-1"}';
    expect(ampResult(failed)?.is_error).toBe(true);
    expect(ampThreadId(`x\n${failed}`)).toBe("T-1");
    const cmd = ampCommand("go", [], { ORCH_RESUME_SESSION: "T-9" });
    expect(cmd.argv).toEqual(["threads", "continue", "T-9", "-x", "go", "--stream-json"]);
    expect(cmd.errorOnOutput?.(failed)).toBe(true);
    expect(cmd.errorOnOutput?.('{"type":"result","is_error":false,"result":"ok"}')).toBe(false);
  });

  test("grok: headless json argv, answer and session id", () => {
    const cmd = grokCommand("fix it", ["--yolo"], { ORCH_RESUME_SESSION: "abc" });
    expect(cmd.argv).toEqual(["-p", "fix it", "--output-format", "json", "-r", "abc", "--yolo"]);
    const ok = '{"text":"done","stopReason":"end_turn","sessionId":"s-1"}';
    expect(cmd.transformOutput?.(ok)).toBe("done");
    expect(grokSessionId(ok)).toBe("s-1");
    expect(cmd.errorOnOutput?.('{"type":"error","message":"nope"}')).toBe(true);
    expect(grokResponse("not json")).toBeNull();
  });

  test("grok: the hub becomes a custom model through GROK_CONFIG, the key stays in an env var", () => {
    const env: Record<string, string | undefined> = { LLM_HUB_V1_URL: "http://hub:8410/v1" };
    const cmd = grokCommand("hi", ["--model", "copilot/m"], env);
    expect(cmd.argv).toEqual(["-p", "hi", "--output-format", "json", "--model", "llm-hub"]);
    const overlay = JSON.parse(env.GROK_CONFIG ?? "{}");
    expect(overlay.model["llm-hub"]).toMatchObject({ model: "copilot/m", base_url: "http://hub:8410/v1", env_key: "LLM_HUB_KEY", api_backend: "chat_completions" });
    expect(env.GROK_CONFIG).not.toContain("api_key");
  });

  test("grok: without a hub the model flag passes through untouched", () => {
    expect(grokCommand("hi", ["--model", "grok-4.6"], {}).argv).toEqual(["-p", "hi", "--output-format", "json", "--model", "grok-4.6"]);
  });

  test("grok-free: the opt-in profile passes the native model even with a hub configured", async () => {
    const home = seedHome();
    const profiles = join(home, "profiles.json");
    const doc = await Bun.file(profiles).json();
    const profile = doc.profiles["grok-free"];
    expect(profile).toMatchObject({ enabled: false, route: "native", allowed_models: [profile.model] });
    expect(doc.models[profile.model]).toMatchObject({ slug: "grok-4.7", harnesses: ["grok"], cost: "free", data_policy: "may-train" });
    profile.enabled = true;
    await Bun.write(profiles, JSON.stringify(doc));
    const bin = fakeBin({ grok: `printf '%s\n' "$@"` });
    const run = orch(home, { PATH: `${bin}:${process.env.PATH}`, LLM_HUB_V1_URL: "http://hub:8410/v1" });
    expect(joined(run("run", "--profile", "grok-free", "fix it").out)).toBe("-p fix it --output-format json --model grok-4.7 --yolo --no-auto-update");
  });

  test("dsh: headless profile, json events, resume, answer and session id", () => {
    const cmd = dshCommand("run tests", ["--approval-policy", "never"], { ORCH_RESUME_SESSION: "session-1" });
    expect(cmd.argv).toEqual(["--profile", "headless", "--json", "--session-id", "session-1", "--approval-policy", "never", "run tests"]);
    const stream = [
      '{"type":"session","sessionId":"session-7","cwd":"/w"}',
      '{"type":"text","text":"working"}',
      '{"type":"final","sessionId":"session-7","reason":"end_turn","text":"all green"}',
    ].join("\n");
    expect(dshAnswer(stream)).toBe("all green");
    expect(dshSessionId(stream)).toBe("session-7");
    expect(cmd.transformOutput?.(stream)).toBe("all green");
    expect(cmd.errorOnOutput?.('{"type":"error","message":"bad flag"}')).toBe(true);
    expect(cmd.errorOnOutput?.(stream)).toBe(false);
  });

  test("dsh: the hub URL and key go to DEEPSEEK_BASE_URL and DEEPSEEK_API_KEY", () => {
    const env: Record<string, string | undefined> = { LLM_HUB_V1_URL: "http://hub:8410/v1" };
    dshCommand("x", [], env);
    expect(env.DEEPSEEK_BASE_URL).toBe("http://hub:8410/v1");
    expect(env.DEEPSEEK_API_KEY).toBe("llm-hub");
    const own: Record<string, string | undefined> = { LLM_HUB_V1_URL: "http://hub/v1", DEEPSEEK_BASE_URL: "https://api.deepseek.com" };
    dshCommand("x", [], own);
    expect(own.DEEPSEEK_BASE_URL).toBe("https://api.deepseek.com");
  });

  test("gemini: headless json argv and answer", () => {
    const cmd = geminiCommand("hi", ["--model", "gemini-3-pro"], { ORCH_RESUME_SESSION: "r1" });
    expect(cmd.argv).toEqual(["-p", "hi", "--output-format", "json", "--approval-mode", "yolo", "--resume", "r1", "--model", "gemini-3-pro"]);
    expect(cmd.transformOutput?.('{"response":"hello","stats":{}}')).toBe("hello");
    expect(cmd.errorOnOutput?.('{"error":{"message":"quota"}}')).toBe(true);
    expect(geminiResponse("no json")).toBeNull();
    expect(geminiCommand("hi", ["--approval-mode", "plan"], {}).argv).toEqual(["-p", "hi", "--output-format", "json", "--approval-mode", "plan"]);
    expect(geminiCommand("hi", ["-y"], {}).argv).not.toContain("--approval-mode");
  });
});
