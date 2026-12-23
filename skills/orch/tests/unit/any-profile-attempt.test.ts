import { test, expect } from "bun:test";
import { resolveAnyForAttempt } from "../../core/commands/any-profile-cli.ts";

const cat: any = {
  settings: { disabled_harnesses: [] },
  models: { m: { slug: "sonnet", harnesses: ["claude"] }, m2: { slug: "haiku", harnesses: ["claude"] } },
  profiles: {
    paid: { harness: "claude", model: "m", cost: "metered", quality: "best", usage: ["runs"] },
    free1: { harness: "claude", model: "m2", cost: "free", usage: ["runs"] },
  },
};

test("attempt resolves to one permitted profile and skips routes already tried", () => {
  const first = resolveAnyForAttempt(cat, "any-profile-cheapest", {}, {});
  expect(first).toEqual({ ok: true, name: "free1" });
  const second = resolveAnyForAttempt(cat, "any-profile-cheapest", { attempts: [{ profile: "free1" }] }, {});
  expect(second).toEqual({ ok: true, name: "paid" }); // paid is a permitted catalog profile, not an implicit fallback
});
test("a profile whose usage excludes runs is never chosen; empty set fails", () => {
  const c = structuredClone(cat);
  c.profiles.paid.usage = ["chat"];
  const r = resolveAnyForAttempt(c, "any-profile", { attempts: [{ profile: "free1" }] }, {});
  expect(r.ok).toBe(false);
});
