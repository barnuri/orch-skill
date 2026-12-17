import { describe, expect, test } from "bun:test";
import { applyFilter, kindsOf, loadFilter, resetFilter, saveFilter, showAllKinds, toggleKind, WAITING_FILTER_KEY, DEFAULT_FILTER } from "./waiting-filter";

const mem = (init?: string) => {
  const m = new Map<string, string>();
  if (init !== undefined) m.set(WAITING_FILTER_KEY, init);
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};

describe("waiting filter", () => {
  test("toggle, all and reset", () => {
    const f = toggleKind(DEFAULT_FILTER, "credential");
    expect(f.hidden).toEqual(["credential"]);
    expect(toggleKind(f, "credential").hidden).toEqual([]);
    expect(showAllKinds(f).hidden).toEqual([]);
    expect(resetFilter()).toEqual(DEFAULT_FILTER);
  });
  test("applyFilter counts hidden rows", () => {
    const rows = [{ kind: "failed" }, { kind: "credential" }, { kind: "credential" }];
    expect(applyFilter(rows, { hidden: ["credential"], showTest: false })).toEqual({ rows: [{ kind: "failed" }], hidden: 2 });
  });
  test("unknown kind is shown and gets a chip", () => {
    expect(applyFilter([{ kind: "brand_new" }], { hidden: ["failed"], showTest: false }).rows).toHaveLength(1);
    expect(kindsOf(["failed"], { failed: 1, brand_new: 2, zero: 0 })).toEqual(["failed", "brand_new"]);
  });
  test("persists and restores", () => {
    const s = mem();
    saveFilter(s, { hidden: ["credential"], showTest: true });
    expect(loadFilter(s)).toEqual({ hidden: ["credential"], showTest: true });
    expect(s.m.get("sandbox.showTestRepos")).toBe("1");
  });
  test("corrupt or wrong-version value gives defaults", () => {
    expect(loadFilter(mem("{nope"))).toEqual(DEFAULT_FILTER);
    expect(loadFilter(mem('{"v":2,"hidden":[],"showTest":true}'))).toEqual(DEFAULT_FILTER);
    expect(loadFilter(mem('{"v":1,"hidden":"x","showTest":true}'))).toEqual(DEFAULT_FILTER);
    expect(loadFilter(mem())).toEqual(DEFAULT_FILTER);
  });
});
