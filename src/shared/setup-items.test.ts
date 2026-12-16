import { describe, expect, test } from "bun:test";
import { matchSetupItem, SETUP_ITEMS, setupItemHash } from "./setup-items";

describe("setup items", () => {
  test("owner-only needs map to a Setup card", () => {
    expect(matchSetupItem("weekly job not run live: minikube Stopped")?.id).toBe("minikube");
    expect(matchSetupItem("blocked: live archive [] because minikube (dispatcher) is Stopped")?.id).toBe("minikube");
    expect(matchSetupItem("missing NVIDIA API key")?.id).toBe("nvidia");
    expect(matchSetupItem("needs the zai key")?.id).toBe("zai");
    expect(matchSetupItem("Artificial Analysis key is not set")?.id).toBe("artificial-analysis");
    expect(matchSetupItem("Kiro login needed")?.id).toBe("kiro");
    expect(matchSetupItem("Devin not signed in")?.id).toBe("devin");
    expect(matchSetupItem("Jules needs an API key")?.id).toBe("jules");
  });

  test("other text is not a setup item", () => {
    expect(matchSetupItem("the export button is missing")).toBeNull();
    expect(matchSetupItem("which branch should I use?")).toBeNull();
    expect(matchSetupItem("")).toBeNull();
  });

  test("every item has a card link and unlock text", () => {
    for (const item of SETUP_ITEMS) {
      expect(item.unlocks.length).toBeGreaterThan(5);
      expect(setupItemHash(item.id)).toBe(`#/sandbox/setup/items?item=${item.id}`);
    }
  });
});
