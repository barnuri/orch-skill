import { describe, expect, test } from "bun:test";
import { linkifyRefs, repoSlug } from "./linkify";

const R = "o/r";
describe("linkifyRefs", () => {
  test("PR keeps its words, only the reference is the link", () => {
    expect(linkifyRefs("PR #251, merged", R)).toBe("[PR #251](https://github.com/o/r/pull/251), merged");
  });
  test("bare #n is an issue link", () => expect(linkifyRefs("see #7.", R)).toBe("see [#7](https://github.com/o/r/issues/7)."));
  test("owner/repo#n wins over the context repo", () => expect(linkifyRefs("x/y#9", R)).toBe("[x/y#9](https://github.com/x/y/issues/9)"));
  test("no repo: only owner/repo#n links", () => {
    expect(linkifyRefs("PR #251 and x/y#9", null)).toBe("PR #251 and [x/y#9](https://github.com/x/y/issues/9)");
  });
  test("sha 7-40 hex becomes a commit link", () => {
    expect(linkifyRefs("fixed in 1a95b40.", R)).toBe("fixed in [1a95b40](https://github.com/o/r/commit/1a95b40).");
  });
  test("no false hits on numbers or words", () => {
    for (const s of ["1234567 items", "deadbeef", "defaced", "C#5", "build 2026-12-17", "abc123", "a#b"]) expect(linkifyRefs(s, R)).toBe(s);
  });
  test("code and existing links are untouched", () => {
    const s = "`PR #1 1a95b40`\n```\n#5 1a95b40\n```\n[PR #2](http://x/y) https://github.com/a/b/pull/3 1a95b40";
    expect(linkifyRefs(s, R)).toBe(s.replace(/ 1a95b40$/, " [1a95b40](https://github.com/o/r/commit/1a95b40)"));
  });
});
describe("repoSlug", () => {
  test("remotes and slugs", () => {
    expect(repoSlug("git@github.com:o/r.git")).toBe("o/r");
    expect(repoSlug("https://github.com/o/r")).toBe("o/r");
    expect(repoSlug("o/r")).toBe("o/r");
    expect(repoSlug("/Users/x/repo")).toBeNull();
    expect(repoSlug(null)).toBeNull();
  });
});
