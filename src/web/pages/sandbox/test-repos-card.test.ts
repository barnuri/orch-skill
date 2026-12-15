import { describe, expect, test } from "bun:test";
import { parseResultsHash, resultsQuery, EMPTY_RESULT_FILTERS } from "./results-view";
import { parsePatterns } from "./TestReposCard";

describe("test repos", () => {
  test("patterns split on lines, commas and spaces, without duplicates", () => {
    expect(parsePatterns("a/b*\n a/b* , c/d\n")).toEqual(["a/b*", "c/d"]);
    expect(parsePatterns("")).toEqual([]);
  });
  test("the Results filter round trips and reaches the query", () => {
    const view = parseResultsHash("#/sandbox/results?test=hide");
    expect(view.filters.test).toBe("hide");
    expect(resultsQuery({ kind: "prs", filters: EMPTY_RESULT_FILTERS }, 0)).toEqual({ kind: "prs" });
    expect(resultsQuery(view, 0)).toMatchObject({ test_repo: "hide" });
  });
});
