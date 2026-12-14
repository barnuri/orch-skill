import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./sandbox-tasks.css", import.meta.url), "utf8");

function rule(selector: string): string {
  const match = css.match(new RegExp(`${selector.replace(/[.]/g, "\\.")}[^{]*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
}

describe("task table columns at 1200px", () => {
  const grid = rule(".sandbox-task-head, .sandbox-task-row");
  const columns = grid.match(/grid-template-columns:\s*([^;]+);/)?.[1] ?? "";

  test("no flexible column may shrink to zero", () => {
    expect(columns).not.toContain("minmax(0");
  });

  test("the repo and model columns keep a readable minimum", () => {
    expect(columns).toMatch(/minmax\(9rem, 1\.5fr\)/);
    expect(columns).toMatch(/minmax\(8rem, 1\.2fr\)/);
  });

  test("the table scrolls instead of overlapping headers", () => {
    expect(grid).toContain("min-width: 52rem");
    expect(rule(".sandbox-task-table")).toContain("overflow-x: auto");
    expect(rule(".sandbox-task-head > *")).toContain("text-overflow: ellipsis");
  });
});
