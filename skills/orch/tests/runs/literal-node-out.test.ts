import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { autoCleanup, nodeOf, orch, seedHome } from "../helpers";

autoCleanup();

function endedJob(home: string, job: string, repo: string): void {
  mkdirSync(join(home, "jobs", job), { recursive: true });
  writeFileSync(join(home, "jobs", job, "exit_code"), "0\n");
  writeFileSync(join(home, "jobs", job, "log"), "");
  writeFileSync(join(home, "jobs", job, "repo"), `${repo}\n`);
}

test("run sync moves a fresh handoff from a literal $ORCH_NODE_OUT folder", () => {
  const home = seedHome();
  const o = orch(home, { ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0", ORCH_TRASH_MOVE: "1" });
  const runId = o("run", "start", "literal out move").out.trim();
  o("node", "add", runId, "move", "Move literal handoff");
  const repo = mkdtempSync(join(tmpdir(), "literal-out-repo-"));
  const literalDir = join(repo, "$ORCH_NODE_OUT");
  mkdirSync(literalDir, { recursive: true });
  const source = join(literalDir, "handoff.md");
  writeFileSync(source, "## Done\nchanged runs.ts\n");
  const job = `literal-move-${process.pid}`;
  endedJob(home, job, repo);
  o("node", "update", runId, "move", "running", "--job", job);

  o("run", "sync", runId, "--no-retry");

  const node = nodeOf(home, runId, "move");
  expect(node.status).toBe("done");
  expect(node.error ?? null).toBeNull();
  const moved = readFileSync(join(o("node", "out", runId, "move").out.trim(), "handoff.md"), "utf8");
  expect(moved.split("\n")[0]).toBe(`> Moved by run sync from ${source}: the job wrote to a folder literally named $ORCH_NODE_OUT.`);
  expect(moved).toContain("changed runs.ts");
  expect(existsSync(source)).toBeFalse();
  expect(existsSync(literalDir)).toBeFalse();
});

test("run sync ignores a stale handoff in a literal ${ORCH_NODE_OUT} folder", () => {
  const home = seedHome();
  const o = orch(home, { ORCH_HEALTH_MONITOR: "0", ORCH_OWNER_FILL: "0", ORCH_TRASH_MOVE: "1" });
  const runId = o("run", "start", "literal out stale").out.trim();
  o("node", "add", runId, "stale", "Ignore stale literal handoff");
  const repo = mkdtempSync(join(tmpdir(), "literal-out-stale-"));
  const literalDir = join(repo, "${ORCH_NODE_OUT}");
  mkdirSync(literalDir, { recursive: true });
  const source = join(literalDir, "handoff.md");
  writeFileSync(source, "old work\n");
  const past = new Date(Date.now() - 3_600_000);
  utimesSync(source, past, past);
  const job = `literal-stale-${process.pid}`;
  endedJob(home, job, repo);
  o("node", "update", runId, "stale", "running", "--job", job);

  o("run", "sync", runId, "--no-retry");

  const node = nodeOf(home, runId, "stale");
  expect(node.status).toBe("error");
  expect(node.error).toBe("ended early without handoff");
  expect(existsSync(source)).toBeTrue();
  const outFile = join(o("node", "out", runId, "stale").out.trim(), "handoff.md");
  expect(existsSync(outFile) ? readFileSync(outFile, "utf8") : "").not.toContain("old work");
});
