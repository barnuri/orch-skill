import { describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const s = await import("./setup-subtabs");

describe("setup sub-tab routing", () => {
  test("GitHub and Models have sub-tabs, the others none", () => {
    expect(s.subTabsOf("github")).toEqual(["token", "repositories", "auto-merge"]);
    expect(s.subTabsOf("models")).toEqual(["policy", "keys", "ranking", "logins"]);
    expect(s.subTabsOf("budget")).toEqual([]);
  });

  test("the default sub-tab is the first one", () => {
    expect(s.pickSub("#/sandbox/setup/github", "github")).toBe("token");
    expect(s.pickSub("#/sandbox/setup/models", "models")).toBe("policy");
    expect(s.pickSub("#/sandbox/setup/egress", "egress")).toBe("");
  });

  test("a deep link picks its sub-tab, a wrong or foreign one falls back to the default", () => {
    expect(s.pickSub("#/sandbox/setup/github/auto-merge", "github")).toBe("auto-merge");
    expect(s.pickSub("#/sandbox/setup/models/logins?x=1", "models")).toBe("logins");
    expect(s.pickSub("#/sandbox/setup/github/nope", "github")).toBe("token");
    expect(s.pickSub("#/sandbox/setup/models/keys", "github")).toBe("token");
  });

  test("subHash builds the deep link and the parent tab still parses", async () => {
    const t = await import("./setup-tabs");
    expect(s.subHash("models", "ranking")).toBe("#/sandbox/setup/models/ranking");
    expect(t.tabFromHash(s.subHash("github", "auto-merge"))).toBe("github");
  });

  test("the router accepts a sub-tab link as the setup screen", async () => {
    const { parseRoute, canonicalSandboxHash } = await import("../../router/route");
    expect(parseRoute("#/sandbox/setup/github/auto-merge")).toEqual({ kind: "sandbox", screen: "setup" });
    expect(canonicalSandboxHash("#/sandbox/setup/models/keys")).toBeNull();
  });
});
