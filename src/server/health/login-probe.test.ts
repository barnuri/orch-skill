import { describe, expect, test } from "bun:test";

import { probeHarnessLogin, type LoginCommandRunner } from "./login-probe";

function stub(code: number, output: string): { run: LoginCommandRunner; calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    run: async (_binary, args) => {
      calls.push(args);
      return { code, output };
    },
  };
}

describe("probeHarnessLogin", () => {
  test("claude reads loggedIn from auth status JSON", async () => {
    const yes = stub(0, JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }));
    expect((await probeHarnessLogin("claude", "/bin/claude", yes.run)).login).toBe("logged_in");
    expect(yes.calls[0]).toEqual(["auth", "status"]);
    const no = stub(1, JSON.stringify({ loggedIn: false, authMethod: "none" }));
    expect((await probeHarnessLogin("claude", "/bin/claude", no.run)).login).toBe("logged_out");
  });

  test("claude with unreadable output is unknown, not logged out", async () => {
    expect((await probeHarnessLogin("claude", "/bin/claude", stub(1, "boom").run)).login).toBe("unknown");
  });

  test("codex is logged in on exit 0 and logged out otherwise", async () => {
    const ok = stub(0, "Logged in using ChatGPT\n");
    expect((await probeHarnessLogin("codex", "/bin/codex", ok.run))).toEqual({ login: "logged_in", message: "Logged in using ChatGPT" });
    expect(ok.calls[0]).toEqual(["login", "status"]);
    expect((await probeHarnessLogin("codex", "/bin/codex", stub(1, "Not logged in").run)).login).toBe("logged_out");
  });

  test("cursor-agent needs exit 0 and the Logged in line", async () => {
    const ok = stub(0, "✓ Login successful!\nLogged in (unable to fetch user details)\n");
    expect((await probeHarnessLogin("cursor-agent", "/bin/cursor-agent", ok.run)).login).toBe("logged_in");
    expect(ok.calls[0]).toEqual(["status"]);
    expect((await probeHarnessLogin("cursor-agent", "/bin/cursor-agent", stub(1, "Not logged in").run)).login).toBe("logged_out");
  });

  test("opencode has credentials when auth list prints a row, logged out when empty", async () => {
    const rows = stub(0, "llm-hub  LLM_HUB_API_KEY  environment\n");
    expect((await probeHarnessLogin("opencode", "/bin/opencode", rows.run)).login).toBe("logged_in");
    expect(rows.calls[0]).toEqual(["auth", "list"]);
    expect((await probeHarnessLogin("opencode", "/bin/opencode", stub(0, "\n").run)).login).toBe("logged_out");
    expect((await probeHarnessLogin("opencode", "/bin/opencode", stub(2, "err").run)).login).toBe("unknown");
  });

  test("copilot stays unknown and runs no command", async () => {
    const s = stub(0, "");
    const result = await probeHarnessLogin("copilot", "/bin/copilot", s.run);
    expect(result.login).toBe("unknown");
    expect(s.calls).toHaveLength(0);
  });

  test("a thrown command error is unknown, never a crash", async () => {
    const run: LoginCommandRunner = async () => {
      throw new Error("spawn failed");
    };
    expect((await probeHarnessLogin("codex", "/bin/codex", run)).login).toBe("unknown");
  });
});
