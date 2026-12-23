import { afterEach, expect, test } from "bun:test";
import { installDom } from "../test/dom";
installDom();
const { LINK_KEY, SANDBOX_LINK_KEY, loadLinkFilters, saveLinkFilters } = await import("./board-prefs");
afterEach(() => localStorage.clear());
test("round trip, separate keys", () => {
  saveLinkFilters({ pr: "none", issue: "has" }, LINK_KEY);
  expect(loadLinkFilters(LINK_KEY)).toEqual({ pr: "none", issue: "has" });
  expect(loadLinkFilters(SANDBOX_LINK_KEY)).toEqual({ pr: "all", issue: "all" });
  expect(JSON.parse(localStorage.getItem(LINK_KEY) ?? "").v).toBe(1);
});
test("corrupt or other version gives defaults", () => {
  for (const bad of ["{oops", "null", '{"v":2,"pr":"has","issue":"has"}', '{"v":1,"pr":"zzz","issue":"has"}', "7"]) {
    localStorage.setItem(LINK_KEY, bad);
    expect(loadLinkFilters(LINK_KEY)).toEqual({ pr: "all", issue: "all" });
  }
});
test("done age: default, round trip, separate keys, invalid", async () => {
  const { DONE_AGE_KEY, SANDBOX_DONE_AGE_KEY, loadDoneAge, saveDoneAge } = await import("./board-prefs");
  expect(loadDoneAge(DONE_AGE_KEY)).toBe("7d");
  saveDoneAge("30d", DONE_AGE_KEY);
  expect(loadDoneAge(DONE_AGE_KEY)).toBe("30d");
  expect(loadDoneAge(SANDBOX_DONE_AGE_KEY)).toBe("7d");
  localStorage.setItem(DONE_AGE_KEY, "bogus");
  expect(loadDoneAge(DONE_AGE_KEY)).toBe("7d");
});
