import { describe, expect, test } from "bun:test";
import { DEFAULT_GATE_CONFIG, evaluateGate } from "../../../../scripts/lib/deploy-gate.ts";

const r = (name: string, status = "completed", conclusion = "success") => ({ name, status, conclusion, id: name });
const io = (log = "", accept = true) => {
  const reruns: string[] = [];
  return { reruns, log: () => log, rerun: (x: { name: string }) => (accept && reruns.push(x.name) > 0) };
};

describe("evaluateGate", () => {
  test("a Mac deploy ignores a failed Windows job", () => {
    const g = evaluateGate([r("check"), r("windows", "completed", "failure")], "macos", DEFAULT_GATE_CONFIG, io());
    expect(g.state).toBe("success");
    expect(g.plan.ignored.map((i) => i.name)).toEqual(["windows"]);
  });
  test("a Windows deploy fails on the Windows job", () => {
    const g = evaluateGate([r("check"), r("windows", "completed", "failure")], "windows", DEFAULT_GATE_CONFIG, io());
    expect(g.state).toBe("failure");
    expect(g.detail).toContain("failed windows=failure");
  });
  test("pending names are reported", () => {
    const g = evaluateGate([r("check", "in_progress", ""), r("windows", "queued", "")], "macos", DEFAULT_GATE_CONFIG, io());
    expect(g.state).toBe("pending");
    expect(g.detail).toContain("waiting for check");
    expect(g.detail).not.toContain("waiting for check, windows");
  });
  test("a known flake is retried once, then fails", () => {
    const x = io("unit/usage-report TIMEOUT");
    const first = evaluateGate([r("check", "completed", "failure")], "macos", DEFAULT_GATE_CONFIG, x);
    expect(first.state).toBe("pending");
    expect(first.retried).toEqual(["check"]);
    expect(x.reruns).toEqual(["check"]);
    const second = evaluateGate([r("check", "completed", "failure")], "macos", DEFAULT_GATE_CONFIG, x, first.retried);
    expect(second.state).toBe("failure");
    expect(x.reruns).toEqual(["check"]);
  });
  test("a real failure next to a flake is not retried", () => {
    const x = io("usage-report TIMEOUT");
    const g = evaluateGate([r("check", "completed", "failure"), r("lint", "completed", "failure")], "linux", DEFAULT_GATE_CONFIG, { ...x, log: (j) => (j.name === "check" ? "usage-report TIMEOUT" : "type error") });
    expect(g.state).toBe("failure");
    expect(x.reruns).toEqual([]);
  });
  test("a refused rerun leaves the failure", () => {
    expect(evaluateGate([r("check", "completed", "failure")], "linux", DEFAULT_GATE_CONFIG, io("usage-report TIMEOUT", false)).state).toBe("failure");
  });
  test("the config map moves an odd name to another OS", () => {
    const cfg = { ...DEFAULT_GATE_CONFIG, check_os_map: { "box-7": "windows" } };
    expect(evaluateGate([r("box-7", "completed", "failure")], "macos", cfg, io()).state).toBe("success");
  });
});
