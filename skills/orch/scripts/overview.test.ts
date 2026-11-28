import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { rm } from "node:fs/promises";

const dirs: string[] = [];

afterAll(async () => {
  await Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("overview CLI", () => {
  test("renders a facts file to self-contained HTML", async () => {
    const dir = await mkdtemp(join(tmpdir(), "orch-overview-"));
    dirs.push(dir);
    const input = join(dir, "facts.json");
    const output = join(dir, "overview.html");
    await writeFile(input, JSON.stringify({ schemaVersion: 1, id: "S1", title: "CLI overview", status: "done" }));
    const proc = Bun.spawn([process.execPath, "skills/orch/scripts/overview.ts", "--input", input, "--output", output], {
      cwd: process.cwd(),
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);
    const html = await readFile(output, "utf8");
    expect(html).toContain("CLI overview");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
  });
});
