import { test, expect } from "bun:test";
import { join } from "node:path";
import { mkdirSync, writeFileSync, utimesSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { jobStatus as procStatus } from "../../core/state/proc";
import { jobStatus as ownersStatus } from "../../core/commands/owners";
import { jobRunning } from "../../core/adapters/herdr";

const mk = (files: Record<string, string>, launchAgeSecs: number | null) => {
  const home = mkdtempSync(join(tmpdir(), "hcgrace-"));
  const dir = join(home, "jobs", "j1");
  mkdirSync(dir, { recursive: true });
  for (const [k, v] of Object.entries(files)) writeFileSync(join(dir, k), v);
  if (launchAgeSecs !== null) {
    const f = join(dir, "herdr-launch.sh");
    writeFileSync(f, "#!/bin/sh\n");
    const t = Date.now() / 1000 - launchAgeSecs;
    utimesSync(f, t, t);
  }
  return { home, dir, jobs: join(home, "jobs") };
};
const all = (j: ReturnType<typeof mk>) => [procStatus(j.jobs, "j1"), ownersStatus(j.home, "j1"), jobRunning(j.dir) ? "running" : "gone"];
const UNK = "done exit=unknown (job process gone without an exit code: killed?)";

test("hc_term job: pending at 2s, PID arrives at 4s, missing at expiry", () => {
  const j = mk({ hc_term: "t9\n" }, 2);
  expect(all(j)).toEqual(["running", "running", "running"]);
  writeFileSync(join(j.dir, "pid"), String(process.pid));
  const t = Date.now() / 1000 - 4;
  utimesSync(join(j.dir, "herdr-launch.sh"), t, t);
  expect(all(j)).toEqual(["running", "running", "running"]);
  const e = mk({ hc_term: "t9\n" }, 16);
  expect(all(e)).toEqual([UNK, UNK, "gone"]);
});

test("explicit exit wins; legacy and malformed controls", () => {
  expect(procStatus(mk({ hc_term: "t9\n", exit_code: "3\n" }, 2).jobs, "j1")).toBe("done exit=3");
  const x = mk({ hc_term: "t9\n", exit_code: "3\n" }, 2);
  expect(ownersStatus(x.home, "j1")).toBe("done exit=3");
  expect(jobRunning(x.dir)).toBe(false);
  for (const f of [{}, { hc_term: "\n" }, { hc_term: "  " }]) expect(all(mk(f, 2))).toEqual([UNK, UNK, "gone"]);
  expect(all(mk({ hc_term: "t9\n" }, null))).toEqual([UNK, UNK, "gone"]); // no launch marker (stale/missing)
  expect(all(mk({ herdr_pane: "w1:p2\n" }, 2))).toEqual(["running", "running", "running"]); // herdr unchanged
  expect(all(mk({ herdr_pane: "w1:p2\n" }, 16))).toEqual([UNK, UNK, "gone"]);
});
