import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { codexResponse, codexSessionId } from "../../core/adapters/codex.ts";
import { autoCleanup, fakeBin, orch, pathWithout, seedHome } from "../helpers";

autoCleanup();
setDefaultTimeout(120_000);

const joined = (value: string) => value.trim().split("\n").filter(Boolean).join(" ");

describe("new coding-agent adapters", () => {
  test("missing binaries return the contract exit code", () => {
    for (const name of ["codex", "aider", "goose"]) {
      const result = orch(seedHome(), { ORCH_BIN_DIRS: "", PATH: pathWithout(name) })("run", name, "hi");
      expect(result.rc).toBe(127);
      expect(result.err).toContain(`${name} not found on PATH`);
    }
  });

  test("node dispatch accepts each adapter", async () => {
    const { VALID_HARNESSES } = await import("../../core/commands/dispatch.ts");
    expect(VALID_HARNESSES).toEqual(expect.arrayContaining(["codex", "aider", "goose"]));
  });

  test("codex uses exec JSONL, resumes, maps effort, and keeps pass-through argv", async () => {
    const home = seedHome();
    const log = `${home}/codex-argv`;
    const bin = fakeBin({ codex: `printf '%s\n' "$@" > "${log}"` });
    const run = orch(home, { PATH: `${bin}:${process.env.PATH}` });
    expect(run("run", "codex", "do it", "--model", "gpt").rc).toBe(0);
    expect(joined(await Bun.file(log).text())).toBe("exec do it --json --model gpt");
    expect(run.env({ ORCH_RESUME_SESSION: "thread-1", ORCH_CHAT_EFFORT: "high" }, "run", "codex", "continue", "--sandbox", "workspace-write").rc).toBe(0);
    expect(joined(await Bun.file(log).text())).toBe('exec resume thread-1 continue --json -c model_reasoning_effort="high" --sandbox workspace-write');
  });

  test("aider and goose use headless, replay-safe argv", () => {
    const home = seedHome();
    const bin = fakeBin({
      aider: `printf '%s\n' "$@"`,
      goose: `printf '%s\n' "$@"`,
    });
    const run = orch(home, { PATH: `${bin}:${process.env.PATH}` });
    expect(joined(run("run", "aider", "fix it", "--model", "m").out)).toBe("--yes --no-stream --message fix it --model m");
    expect(joined(run("run", "goose", "fix it", "--provider", "openai").out)).toBe("run --text fix it --no-session --provider openai");
  });

  test("codex stream parser returns final text and thread id only", () => {
    const stream = [
      JSON.stringify({ type: "thread.started", thread_id: "thread-9" }),
      JSON.stringify({ type: "turn.started" }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "done" } }),
      JSON.stringify({ type: "turn.completed" }),
    ].join("\n");
    expect(codexSessionId(stream)).toBe("thread-9");
    expect(codexResponse(stream)).toBe("done");
  });
});
