import { describe, expect, test } from "bun:test";
import { buildQuotaCards, filterCards, levelOf } from "./quota-view";

describe("levelOf", () => {
  test("five levels", () => {
    expect([0, 49, 50, 75, 90].map((p) => levelOf(p, false))).toEqual(["ok", "ok", "warn", "high", "crit"]);
    expect(levelOf(10, true)).toBe("out");
  });
  test("unknown percent is unknown or out, never ok", () => {
    expect(levelOf(null, false)).toBe("unknown");
    expect(levelOf(null, true)).toBe("out");
  });
});

describe("cards", () => {
  const cards = buildQuotaCards(null, [], { freehand: { available: true }, kilo: { available: false, reason: "no login" }, cline: { available: false, reason: "binary missing" } });
  test("harness availability", () => {
    expect(cards.map((c) => [c.name, c.availability])).toEqual([["cline", "not installed"], ["freehand", "available"], ["kilo", "no login"]]);
  });
  test("filters", () => {
    const f = { onlyQuota: false, onlyAvailable: true, kind: "all" as const, text: "" };
    expect(filterCards(cards, f).map((c) => c.name)).toEqual(["freehand"]);
    expect(filterCards(cards, { ...f, onlyAvailable: false, text: "KIL" }).map((c) => c.name)).toEqual(["kilo"]);
    expect(filterCards(cards, { ...f, onlyAvailable: false, kind: "provider" })).toEqual([]);
  });
});
