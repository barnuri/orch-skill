import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendLearningArchive, improvementStatus, listLearningArchive } from "./archive";

const entry = (branch: string) => ({ branch, slug: "s", reason: "r", baselineScore: 1, candidateScore: 2, createdAt: "2026-12-21T00:00:00Z", pullRequestUrl: null });

test("corrupt archive is kept aside, status reports entries", async () => {
  const home = mkdtempSync(join(tmpdir(), "arch-"));
  const ctx = { paths: { home } } as never;
  expect((await improvementStatus(ctx)).archiveExists).toBe(false);
  writeFileSync(join(home, "learning-archive.json"), "{broken");
  await appendLearningArchive(ctx, entry("learn/a"));
  expect(readdirSync(home).some((f) => f.includes(".corrupt-"))).toBe(true);
  expect((await listLearningArchive(ctx)).length).toBe(1);
  const st = await improvementStatus(ctx);
  expect(st.entries).toBe(1);
  expect(st.lastBranch).toBe("learn/a");
});
