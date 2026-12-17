import { describe, expect, test } from "bun:test";

import { LoginRunner } from "./login-runner";
import type { LoginJobRuntime, LoginJobSpec } from "./login-runtime";

class FakeLoginRuntime implements LoginJobRuntime {
  created?: LoginJobSpec;
  stopped: string[] = [];
  chunks: string[] = [];
  result: "success" | "failed" = "success";
  release?: () => void;

  async create(spec: LoginJobSpec): Promise<void> {
    this.created = spec;
  }

  async *logs(_id: string, _namespace: string, _signal: AbortSignal): AsyncIterable<string> {
    for (const chunk of this.chunks) {
      yield chunk;
    }
  }

  async wait(_id: string, _namespace: string, signal: AbortSignal): Promise<"success" | "failed"> {
    if (this.release === undefined) {
      return this.result;
    }
    await new Promise<void>((resolve) => {
      this.release = resolve;
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    return this.result;
  }

  async stop(id: string, _namespace: string): Promise<void> {
    this.stopped.push(id);
  }
}

async function waitFor(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 1000;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error("timed out waiting for login runner");
    }
    await Bun.sleep(5);
  }
}

describe("LoginRunner", () => {
  test("creates a Job with the harness command and read-write subPath inputs", async () => {
    const runtime = new FakeLoginRuntime();
    runtime.chunks = ["https://example.test/device\n", "success\n"];
    const runner = new LoginRunner({ runtime, namespace: "agents", loginsClaim: "logins", image: "worker:test", timeoutSeconds: 1 });

    const started = await runner.start({ harness: "copilot", configPath: "/home/agent/.config/github-copilot" });
    await waitFor(() => runner.get(started.id)?.state === "success");

    expect(runtime.created).toMatchObject({
      harness: "copilot",
      command: "copilot login",
      configPath: "/home/agent/.config/github-copilot",
      namespace: "agents",
      loginsClaim: "logins",
      image: "worker:test",
      timeoutSeconds: 1,
    });
    expect(runner.get(started.id)?.output).toContain("device");
    expect(runtime.stopped).toEqual([started.id]);
  });

  test("status carries the parsed device URL and code", async () => {
    const runtime = new FakeLoginRuntime();
    runtime.chunks = ["First copy your code: 8F43-6FCF\n", "Open https://github.com/login/device\n"];
    const runner = new LoginRunner({ runtime });
    const started = await runner.start({ harness: "copilot" });
    await waitFor(() => runner.get(started.id)?.state === "success");
    expect(runner.get(started.id)?.device).toEqual({ url: "https://github.com/login/device", code: "8F43-6FCF" });
  });

  test("streams output and state events", async () => {
    const runtime = new FakeLoginRuntime();
    runtime.chunks = ["code: ABCD\n"];
    const runner = new LoginRunner({ runtime });
    const started = await runner.start({ harness: "kilo" });
    const events: string[] = [];
    const unsubscribe = runner.subscribe(started.id, (event) => events.push(`${event.type}:${JSON.stringify(event.data)}`));

    await waitFor(() => events.some((event) => event.includes("code: ABCD")));
    expect(events.some((event) => event.startsWith("state:"))).toBeTrue();
    expect(events.some((event) => event.startsWith("output:"))).toBeTrue();
    unsubscribe?.();
  });

  test("stops on the 10-minute timeout boundary and deletes the Job", async () => {
    const runtime = new FakeLoginRuntime();
    runtime.release = () => {};
    const runner = new LoginRunner({ runtime, timeoutSeconds: 0.01 });
    const started = await runner.start({ harness: "opencode" });

    await waitFor(() => runner.get(started.id)?.state === "timeout" && runtime.stopped.length === 1);
    expect(runtime.stopped).toEqual([started.id]);
  });

  test("rejects unsafe harness names and duplicate running logins", async () => {
    const runtime = new FakeLoginRuntime();
    const runner = new LoginRunner({ runtime });
    await expect(runner.start({ harness: "../copilot" })).rejects.toThrow("lowercase");
    runtime.release = () => {};
    await runner.start({ harness: "copilot" });
    await expect(runner.start({ harness: "copilot" })).rejects.toThrow("already running");
  });
});
