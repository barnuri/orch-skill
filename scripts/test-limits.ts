#!/usr/bin/env bun
// Enforce a suite wall time and a per-test timeout around a test command.
// Usage: bun scripts/test-limits.ts --profile local|ci [--budgets FILE] -- <command...>
// "{per_test_ms}" in the command becomes the per-test cap in ms (for `bun test --timeout`).
// Budgets come from test-budgets.json. A missing file, profile or invalid number exits 2.
// The child's own failure exit code is kept; a wall-time overrun exits 124.
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

export type Budget = { suite_wall_s: number; per_test_s: number; top_slow: number };

export function loadBudget(file: string, profile: string): Budget {
  let raw: any;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`budgets file unreadable or invalid JSON: ${file}`);
  }
  const b = raw?.profiles?.[profile];
  if (!b) throw new Error(`profile "${profile}" missing in ${file}`);
  for (const k of ["suite_wall_s", "per_test_s", "top_slow"] as const) {
    if (typeof b[k] !== "number" || !Number.isFinite(b[k]) || b[k] <= 0) throw new Error(`budget ${profile}.${k} must be a positive number`);
  }
  return b;
}

interface Timing {
  readonly name: string;
  readonly s: number;
}

function children(node: Bun.XML.Node, name: string): Bun.XML.Node[] {
  return node.children.filter((child): child is Bun.XML.Node =>
    typeof child !== "string" && "name" in child && child.name === name);
}

function bunTimings(file: string): Timing[] {
  const root = Bun.XML.parse(readFileSync(file), { compact: false });
  const cases = children(root, "testsuite").flatMap((suite) => children(suite, "testcase"));
  const executed = cases.filter((entry) => children(entry, "skipped").length === 0);
  if (root.name !== "testsuites" || !executed.length || cases.length !== Number(root.attributes.tests) ||
      cases.length - executed.length !== Number(root.attributes.skipped)) {
    throw new Error("Incomplete JUnit test counts");
  }
  return executed.map(({ attributes: { name, time } }) => {
    const s = Number(time);
    if (!name || !time?.trim() || !Number.isFinite(s) || s < 0) {
      throw new Error(`Invalid duration for ${name}`);
    }
    return { name, s };
  });
}

function consoleTimings(raw: string): Timing[] {
  const output = raw.replace(/\x1b\[[0-9;]*m/g, "");
  const rows: { name: string; s: number }[] = [];
  for (const m of output.matchAll(/^(\S+)\s+\d+ passed.*\((\d+(?:\.\d+)?)s\)/gm)) rows.push({ name: m[1]!, s: Number(m[2]) });
  for (const m of output.matchAll(/^\s*(?:\(pass\)|✓)\s+(.+?)\s+\[(\d+(?:\.\d+)?)ms\]/gm)) rows.push({ name: m[1]!, s: Number(m[2]) / 1000 });
  return rows;
}

if (import.meta.main) {
  const a = process.argv.slice(2);
  const dd = a.indexOf("--");
  const opts = dd < 0 ? a : a.slice(0, dd);
  const cmd = dd < 0 ? [] : a.slice(dd + 1);
  const get = (f: string) => opts[opts.indexOf(f) + 1];
  const profile = opts.includes("--profile") ? get("--profile")! : "";
  const file = resolve(opts.includes("--budgets") ? get("--budgets")! : `${import.meta.dir}/../test-budgets.json`);
  if (!profile || cmd.length === 0) {
    console.error("usage: test-limits.ts --profile local|ci [--budgets FILE] -- <command...>");
    process.exit(2);
  }
  let b: Budget;
  try {
    b = loadBudget(file, profile);
  } catch (e) {
    console.error(`test-limits: ${(e as Error).message}`);
    process.exit(2);
  }
  const t0 = Date.now();
  const resolved = cmd.map((x) => x.replaceAll("{per_test_ms}", String(b.per_test_s * 1000)));
  // Explicit test timeouts override Bun's default. Check the measured durations independently.
  const bunTest = cmd[1] === "test" && /^(bun|bun-debug)(\.exe)?$/i.test(basename(cmd[0] ?? ""));
  using reports = bunTest ? mkdtempDisposableSync(join(tmpdir(), "test-limits-")) : undefined;
  const report = reports && join(reports.path, "results.xml");
  if (report) {
    resolved.splice(2, 0, "--reporter=junit", "--reporter-junit-suites=flat", `--reporter-outfile=${report}`);
  }
  const p = Bun.spawn(resolved, {
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, ORCH_TEST_FILE_CAP: String(b.per_test_s), ORCH_TEST_PER_TEST_S: String(b.per_test_s) },
  });
  let out = "";
  const pump = async (s: ReadableStream<Uint8Array>, w: (x: string) => void) => {
    for await (const c of s) {
      const t = new TextDecoder().decode(c);
      out += t;
      w(t);
    }
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    p.kill("SIGKILL");
  }, b.suite_wall_s * 1000);
  await Promise.all([pump(p.stdout, (t) => process.stdout.write(t)), pump(p.stderr, (t) => process.stderr.write(t))]);
  const code = await p.exited;
  clearTimeout(timer);
  const wall = (Date.now() - t0) / 1000;
  console.error(`test-limits[${profile}]: wall ${wall.toFixed(1)}s of ${b.suite_wall_s}s, per-test cap ${b.per_test_s}s`);
  process.exitCode = code;
  if (timedOut || wall > b.suite_wall_s) {
    console.error(`test-limits: FAIL suite wall time exceeded ${b.suite_wall_s}s`);
    process.exitCode = 124;
  }
  let rows: Timing[];
  try {
    rows = report && process.exitCode === 0 ? bunTimings(report) : consoleTimings(out);
  } catch (error) {
    console.error("test-limits: FAIL missing or invalid Bun timings:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
    rows = [];
  }
  rows.sort((a, b) => b.s - a.s);
  for (const row of rows.slice(0, b.top_slow)) {
    console.error(`  slow ${row.s.toFixed(1)}s ${row.name}`);
  }
  if (report && process.exitCode === 0 && rows[0] && rows[0].s > b.per_test_s) {
    console.error(`test-limits: FAIL per-test cap exceeded ${b.per_test_s}s: ${rows[0].name} (${rows[0].s}s)`);
    process.exitCode = 1;
  }
}
