import { describe, expect, test } from "bun:test";

import { reconnectDelay, reconnectMessage, sandboxBadge } from "./sandbox-host-state";

describe("sandbox host state text", () => {
  test("badge", () => {
    const clock = () => "10:05";
    expect(sandboxBadge({ sandbox_state: "updating" }, clock)).toBe("updating…");
    expect(sandboxBadge({ sandbox_state: "not_answering", last_seen_at: "2026-12-15T10:05:00Z" }, clock)).toBe("not answering since 10:05");
    expect(sandboxBadge({ sandbox_state: "up" })).toBeNull();
    expect(sandboxBadge({})).toBeNull();
  });

  test("banner", () => {
    expect(reconnectMessage({ sandbox_state: "updating" })).toBe("Sandbox is updating, reconnecting…");
    expect(reconnectMessage({ sandbox_state: "not_answering" })).toBe("Sandbox is not answering, reconnecting…");
    expect(reconnectMessage({ sandbox_state: "up" })).toBeNull();
    expect(reconnectMessage(undefined)).toBeNull();
  });

  test("backoff doubles and caps at 60 s", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(reconnectDelay)).toEqual([3000, 6000, 12000, 24000, 48000, 60000, 60000]);
  });
});
