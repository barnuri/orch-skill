import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OrchPaths } from "../types/orch-paths";
import { boardCardsForRun, nodeTrace } from "./board-reader";

const home = mkdtempSync(join(tmpdir(), "board-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
const paths = { home, runs: join(home, "runs") } as OrchPaths;
const dir = join(paths.runs, "20261217-board-a");
mkdirSync(join(dir, "out", "n2"), { recursive: true });
const node = (id: string, status: string, extra: Record<string, unknown> = {}) => ({ id, label: `L-${id}`, status, profile: null, adapter: null, job_id: null, started: "2026-12-17T10:00:00Z", finished: status === "done" ? "2026-12-17T10:01:00Z" : null, error: null, log_tail: [], ...extra });
writeFileSync(join(dir, "state.json"), JSON.stringify({
  run_id: "20261217-board-a", title: "Board run", status: "running", started: "2026-12-17T10:00:00Z", finished: null, harness_session: "s",
  nodes: [node("n1", "done"), node("n2", "waiting"), node("n3", "error"), node("n4", "waiting")], edges: [["n1", "n2"], ["n3", "n4"]],
}));
writeFileSync(join(dir, "out", "n2", "handoff.md"), "# Did it\nSee https://github.com/a/b/issues/7 and https://github.com/a/b/pull/8\n");

test("cards get columns, summary and links", () => {
  const cards = Object.fromEntries(boardCardsForRun(paths, "20261217-board-a").map((c) => [c.id, c]));
  expect(cards.n1?.column).toBe("done");
  expect(cards.n1?.duration_ms).toBe(60_000);
  expect(cards.n2?.column).toBe("open");
  expect(cards.n2?.summary).toBe("Did it");
  expect(cards.n2?.issue_url).toBe("https://github.com/a/b/issues/7");
  expect(cards.n2?.pr_state).toBe("unknown");
  expect(cards.n3?.column).toBe("needs-me");
  expect(cards.n4?.column).toBe("stalled");
});

test("trace reads the handoff; unknown node is null", () => {
  expect(nodeTrace(paths, "20261217-board-a", "n2")?.handoff).toContain("Did it");
  expect(nodeTrace(paths, "20261217-board-a", "zz")).toBeNull();
  expect(boardCardsForRun(paths, "nope")).toEqual([]);
});
