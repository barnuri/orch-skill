import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/** A bare `header` rule made every card or section <header> a 52px sticky bar and clipped Setup card heads. */
test("the page bar rule never targets a bare header element", () => {
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  const bare = css.split("\n").filter((line) => /^\s*header\s*[{,]/.test(line));
  expect(bare).toEqual([]);
});
