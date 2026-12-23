import { describe, expect, test } from "bun:test";
import type { RouteSanityRow } from "../../api/route-sanity";
import { latestLabel, runnableIds, safeText, selectable, toggle, toggleAll, verifiedLabel } from "./route-sanity-view";

const row = (id: string, over: Partial<RouteSanityRow["candidate"]> = {}, state: Partial<RouteSanityRow["state"]> = {}): RouteSanityRow => ({
  candidate: { host: "h", route: "r", provider: "p", harness: "x", model: id, unavailableReason: null, free: true, ...over },
  state: { id, lastVerifiedSuccess: null, latestAttempt: null, ...state },
});

describe("route sanity view", () => {
  const rows = [row("a"), row("b"), row("c", { unavailableReason: "no login" }), row("d", { free: false })];
  test("only free available rows are selectable", () => expect(rows.map(selectable)).toEqual([true, true, false, false]));
  test("toggle and select all", () => {
    expect([...toggle(new Set(), "a")]).toEqual(["a"]);
    expect([...toggleAll(new Set(), rows)]).toEqual(["a", "b"]);
    expect(toggleAll(new Set(["a", "b"]), rows).size).toBe(0);
  });
  test("empty selection runs nothing; stale ids are dropped", () => {
    expect(runnableIds(new Set(), rows)).toEqual([]);
    expect(runnableIds(new Set(["a", "c", "zz"]), rows)).toEqual(["a"]);
  });
  test("never vs success is separate from latest failure", () => {
    expect(verifiedLabel(rows[0]!)).toBe("Never");
    const r = row("e", {}, { lastVerifiedSuccess: "2026-12-01T10:00:00Z", latestAttempt: { at: "2026-12-02T10:00:00Z", result: "failed", actualModel: null, reason: "x" } });
    expect(verifiedLabel(r)).not.toBe("Never");
    expect(latestLabel(r)).toContain("Failed");
    expect(latestLabel(rows[0]!)).toBe("No attempt yet");
  });
  test("failure text is redacted", () => expect(safeText("Bearer abc123 gsk_abcdefgh12345")).not.toMatch(/abc123|gsk_abcdefgh/));
});
