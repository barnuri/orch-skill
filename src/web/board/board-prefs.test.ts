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
