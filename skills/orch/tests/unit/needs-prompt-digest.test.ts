import { describe, expect, test } from "bun:test";
import { narrowNeedsPrompt } from "../../core/commands/inbox.ts";

const msg = (ids: string) => ({ id: "m1", from: "watchdog", kind: "tell", text: `ready-needs-prompt: LOUD: ready nodes have NO stored prompt, so the scheduler can never start them: ${ids}. Store one: dispatch.ts node dispatch r <node> "<prompt>" or recreate with node add --prompt.` }) as never;

describe("narrowNeedsPrompt (digest revalidation)", () => {
  test("mixed with dotted id: stale id disappears, live id survives", () => {
    const r = narrowNeedsPrompt(msg("fix.a1,b.c"), { "ready-needs-prompt": "b.c" });
    expect(r.drop).toBeNull();
    expect(r.text).toContain("start them: b.c. Store one:");
    expect(r.text).not.toContain("fix.a1");
  });
  test("all stale: dropped", () => {
    expect(narrowNeedsPrompt(msg("a"), { "ready-needs-prompt": "z" }).drop).toContain("stale");
  });
  test("all still missing: unchanged", () => {
    expect(narrowNeedsPrompt(msg("a,b"), { "ready-needs-prompt": "a,b" })).toEqual({ drop: null, text: null });
  });
  test("no stall info: kept", () => {
    expect(narrowNeedsPrompt(msg("a"), null)).toEqual({ drop: null, text: null });
  });
});
