import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readDeployHistory } from "./deploy-history";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});

function home(lines: string): string {
  const h = mkdtempSync(join(tmpdir(), "orch-hist-"));
  homes.push(h);
  mkdirSync(join(h, "deploy"));
  writeFileSync(join(h, "deploy", "history.jsonl"), lines);
  return h;
}

const ok = (n: number) => JSON.stringify({ at: `2026-01-${String(n).padStart(2, "0")}T00:00:00Z`, ref: "origin/master", ok: true, sha: String(n).repeat(40).slice(0, 40) });

describe("readDeployHistory", () => {
  test("no file: empty", () => {
    expect(readDeployHistory(mkdtempSync(join(tmpdir(), "orch-none-")), null)).toEqual([]);
  });

  test("carries the owner's skip note", () => {
    const line = JSON.stringify({ at: "2026-01-01T00:00:00Z", ok: true, sha: "a".repeat(40), skipped_checks: "checks skipped by the owner", skipped_detail: "failure CI=failure" });
    const [item] = readDeployHistory(home(line + "\n"), null);
    expect(item).toMatchObject({ skipped_checks: "checks skipped by the owner", skipped_detail: "failure CI=failure" });
    expect(readDeployHistory(home(ok(1) + "\n"), null)[0]?.skipped_checks).toBeNull();
  });

  test("reads the checks summary and a waiting entry", () => {
    const checks = { host: "macos", waited: ["check"], ignored: [{ name: "windows", reason: "windows check, this host is macos" }], failed: [], pending: ["check"], retried: [] };
    const waiting = JSON.stringify({ at: "2026-01-01T00:00:00Z", ok: false, state: "waiting", sha: "a".repeat(40), waiting: "waiting for check", checks });
    const [w] = readDeployHistory(home(waiting + "\n"), "https://github.com/o/r");
    expect(w).toMatchObject({ state: "waiting", waiting: "waiting for check", reason: null, checks_url: null, checks });
    const failed = JSON.stringify({ at: "2026-01-02T00:00:00Z", ok: false, sha: "b".repeat(40), reason: "x" });
    expect(readDeployHistory(home(failed + "\n"), null)[0]).toMatchObject({ state: "failed", checks: null, waiting: null });
    expect(readDeployHistory(home(ok(1) + "\n"), null)[0]?.state).toBe("deployed");
  });

  test("newest first, capped at 10", () => {
    const h = home(Array.from({ length: 12 }, (_, i) => ok(i + 1)).join("\n") + "\n");
    const items = readDeployHistory(h, null);
    expect(items).toHaveLength(10);
    expect(items[0]?.at).toBe("2026-01-12T00:00:00Z");
    expect(items[9]?.at).toBe("2026-01-03T00:00:00Z");
  });

  test("a failure has its reason and the checks page of the sha; a success has neither", () => {
    const failed = JSON.stringify({ at: "2026-02-01T00:00:00Z", ok: false, reason: "GitHub checks failed: check=failure", sha: "c".repeat(40) });
    const items = readDeployHistory(home(`${ok(1)}\n${failed}\n`), "https://github.com/o/r");
    expect(items[0]).toMatchObject({ ok: false, reason: "GitHub checks failed: check=failure", short: "ccccccc", checks_url: `https://github.com/o/r/commit/${"c".repeat(40)}/checks` });
    expect(items[1]).toMatchObject({ ok: true, reason: null, checks_url: null });
  });

  test("a failure without a repo url has no link; broken lines are skipped", () => {
    const failed = JSON.stringify({ at: "2026-02-01T00:00:00Z", ok: false, sha: "c".repeat(40) });
    const items = readDeployHistory(home(`not json\n{"ok":true}\n${failed}\n`), null);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ reason: "unknown", checks_url: null });
  });
});
