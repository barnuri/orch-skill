import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { KubectlLoginRuntime } from "./kubectl-login-runtime";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    Bun.spawnSync(["trash", dir]);
  }
});

describe("KubectlLoginRuntime", () => {
  test("creates a Job whose harness-logins subPath is read-write", async () => {
    const dir = mkdtempSync(join(tmpdir(), "orch-login-runtime-"));
    tempDirs.push(dir);
    const inputPath = join(dir, "input.json");
    const fake = join(dir, "kubectl");
    writeFileSync(fake, `#!/usr/bin/env bun\nawait Bun.stdin.text().then((text) => Bun.write(${JSON.stringify(inputPath)}, text));\n`, { mode: 0o755 });
    const runtime = new KubectlLoginRuntime(fake);

    await runtime.create({
      id: "orch-login-copilot-1234",
      harness: "copilot",
      command: "copilot login",
      configPath: "/root/.config/github-copilot",
      namespace: "agent-system",
      loginsClaim: "harness-logins",
      image: "worker:test",
      timeoutSeconds: 600,
    });

    const manifest = JSON.parse(readFileSync(inputPath, "utf8"));
    expect(manifest.spec.activeDeadlineSeconds).toBe(600);
    expect(manifest.spec.template.spec.automountServiceAccountToken).toBeFalse();
    expect(manifest.spec.template.spec.containers[0].command).toEqual(["/bin/sh", "-lc", "copilot login"]);
    expect(manifest.spec.template.spec.containers[0].volumeMounts[0]).toEqual({
      name: "harness-logins",
      mountPath: "/root/.config/github-copilot",
      subPath: "copilot",
      readOnly: false,
    });
  });
});
