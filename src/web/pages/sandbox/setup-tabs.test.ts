import { beforeEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const t = await import("./setup-tabs");

const neutral = { level: "neutral", count: null } as const;
const states = (over: Partial<Record<(typeof t.SETUP_TABS)[number], { level: "ok" | "attention" | "neutral"; count: number | null }>> = {}) =>
  Object.fromEntries(t.SETUP_TABS.map((tab) => [tab, over[tab] ?? neutral])) as Record<(typeof t.SETUP_TABS)[number], { level: "ok" | "attention" | "neutral"; count: number | null }>;

beforeEach(() => localStorage.clear());

describe("setup tab routing", () => {
  test("reads the tab from a deep link and rejects unknown names", () => {
    expect(t.tabFromHash("#/sandbox/setup/models")).toBe("models");
    expect(t.tabFromHash("#/sandbox/setup/models?x=1")).toBe("models");
    expect(t.tabFromHash("#/sandbox/setup")).toBeNull();
    expect(t.tabFromHash("#/sandbox/setup/nope")).toBeNull();
    expect(t.tabHash("egress")).toBe("#/sandbox/setup/egress");
  });

  test("a deep link wins over memory and status", () => {
    const s = states({ dispatcher: { level: "attention", count: 2 } });
    expect(t.pickTab("#/sandbox/setup/folders", "models", s, t.SETUP_TABS)).toBe("folders");
  });

  test("the bare link opens the remembered tab, else the first tab that needs attention, else Install", () => {
    const s = states({ github: { level: "attention", count: 1 }, egress: { level: "attention", count: 1 } });
    expect(t.pickTab("#/sandbox/setup", "models", s, t.SETUP_TABS)).toBe("models");
    expect(t.pickTab("#/sandbox/setup", null, s, t.SETUP_TABS)).toBe("github");
    expect(t.pickTab("#/sandbox/setup", null, states(), t.SETUP_TABS)).toBe("install");
  });

  test("a tab that is not available is skipped", () => {
    expect(t.pickTab("#/sandbox/setup/models", null, states(), ["install"])).toBe("install");
    expect(t.pickTab("#/sandbox/setup", "budget", states(), ["install"])).toBe("install");
  });

  test("memory is kept per host", () => {
    t.rememberTab("local", "models");
    t.rememberTab("win", "egress");
    expect(t.readRememberedTab("local")).toBe("models");
    expect(t.readRememberedTab("win")).toBe("egress");
    expect(t.readRememberedTab("other")).toBeNull();
  });
});

describe("setup tab links in the router", () => {
  test("#/sandbox/setup/<tab> is the setup screen and an extra segment after another screen is not", async () => {
    const { parseRoute, canonicalSandboxHash } = await import("../../router/route");
    expect(parseRoute("#/sandbox/setup/models")).toEqual({ kind: "sandbox", screen: "setup" });
    expect(parseRoute("#/sandbox/setup")).toEqual({ kind: "sandbox", screen: "setup" });
    expect(parseRoute("#/sandbox/tasks/x")).not.toEqual({ kind: "sandbox", screen: "tasks" });
    expect(canonicalSandboxHash("#/sandbox/setup/models")).toBeNull();
  });
});
