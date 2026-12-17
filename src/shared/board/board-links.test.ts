import { expect, test } from "bun:test";
import { extractLinks } from "./board-links";

test("finds first pr and issue", () => {
  const l = extractLinks(null, "see https://github.com/a/b/issues/4 and https://github.com/a/b/pull/9 then https://github.com/a/b/pull/10");
  expect(l).toEqual({ issue_url: "https://github.com/a/b/issues/4", pr_url: "https://github.com/a/b/pull/9" });
});
test("jira and none", () => {
  expect(extractLinks("https://x.atlassian.net/browse/ABC-12").issue_url).toBe("https://x.atlassian.net/browse/ABC-12");
  expect(extractLinks("nothing")).toEqual({ issue_url: null, pr_url: null });
});
