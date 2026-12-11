import { test, expect } from "bun:test";
import { orch, seedHome, autoCleanup } from "../helpers";
import { loadRun } from "../../core/state/store.ts";
autoCleanup();

test("node update covered --by links the replacement node", async () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "covered by run").out.trim();
  expect(o("node", "add", R, "old", "Old").rc).toBe(0);
  expect(o("node", "add", R, "new", "New").rc).toBe(0);
  expect(o("node", "update", R, "old", "covered", "--force", "--by", "new", "--reason", "replaced").rc).toBe(0);
  const run = (await loadRun(home, R))!;
  const old = run.nodes.find((n: any) => n.id === "old") as any;
  expect(old.status).toBe("covered");
  expect(old.covered_by).toBe(`${R}/new`);
});

test("--by needs the covered status and a node of the run", () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "covered by errors").out.trim();
  expect(o("node", "add", R, "old", "Old").rc).toBe(0);
  expect(o("node", "update", R, "old", "done", "--force", "--by", "old").rc).not.toBe(0);
  expect(o("node", "update", R, "old", "covered", "--force", "--by", "missing").rc).not.toBe(0);
  expect(o("node", "update", R, "old", "covered", "--force", "--by", "old").rc).not.toBe(0);
});
