import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { effectiveHarness, swappedModel } from "../../core/adapters/routing.ts";
import { autoCleanup, editJson, orch, readJson, seedHome } from "../helpers";
autoCleanup();

const fx = (f: string) => JSON.parse(readFileSync(join(import.meta.dir, "..", "fixtures", f), "utf8"));
// Offline snapshots (2026-12-16) of ~/.harness-orch/profiles.json and the hub's GET /v1/models.
const cat = fx("profiles-swap.json");
const served = new Set<string>(fx("hub-models.json"));

describe("swapped harness model mapping", () => {
  test("repair stale free aliases before migration and never swap free/auto to a paid route", () => {
    const home = seedHome();
    const file = join(home, "profiles.json");
    const harnesses = ["claude", "opencode", "copilot", "pi"];
    editJson(file, (d) => {
      delete d.models["hub-free-auto"];
      d.settings.active_harness = "freehand";
      d.settings.llm_hub = { mode: "smart-auto" };
      for (const h of harnesses) {
        d.models[`${h}-hub-free-auto`] = { slug: "hub-free-auto", harnesses: [h] };
      }
    });
    const o = orch(home);
    expect(o("init", "--quiet").rc).toBe(0);
    const doc = readJson(file);
    expect(doc.models["hub-free-auto"].slug).toBe("free/auto");
    for (const h of harnesses) {
      const profile = doc.profiles[`${h}-smart-auto`];
      expect(doc.models[`${h}-hub-free-auto`].slug).toBe("free/auto");
      expect(swappedModel(doc, profile, profile.model, "").model).toBe("free/auto");
      doc.models[profile.model].tags.push("hub-unserved");
      expect(swappedModel(doc, profile, profile.model, "").error).toContain("free/auto");
      doc.models[profile.model].tags.pop();
    }
    expect(o("init", "--quiet").rc).toBe(0);
    expect(readJson(file)).toEqual(doc);
  });
  test("every profile resolves to a model the hub serves under active_harness=freehand", () => {
    for (const [name, p] of Object.entries<any>(cat.profiles)) {
      if (effectiveHarness(cat, p) === p.harness) continue;
      const r = swappedModel(cat, p, cat.models[p.model] ? p.model : "", "", served);
      expect({ name, error: r.error }).toEqual({ name, error: "" });
      expect(served.has(r.model)).toBe(true);
      expect(r.model).not.toBe(p.model);
    }
  });

  test("smart-auto profiles map to hub/smart-auto-<tier>; pinned hub models keep their slug", () => {
    const p = cat.profiles["claude-smart-auto"];
    expect(swappedModel(cat, p, "", "").model).toBe("hub/smart-auto-balance");
    expect(swappedModel(cat, p, "", "intelligence").model).toBe("hub/smart-auto-intelligence");
    expect(swappedModel(cat, cat.profiles["gw-opus"], "hub-llmgw-bedrock-claude-opus-5-5", "").model).toBe("llmgw/bedrock/claude-opus-5-5");
  });

  test("no mapping fails with a clear message", () => {
    const c = { settings: { active_harness: "freehand" }, models: { x: { slug: "sonnet", harnesses: ["claude"] } } };
    const r = swappedModel(c, { harness: "claude", model: "x" }, "x", "");
    expect(r.model).toBe("");
    expect(r.error).toContain("no hub mapping for swapped harness freehand");
  });
});
