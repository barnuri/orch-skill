import { expect, test } from "bun:test";
import { nextFire, parseSnooze } from "./reminder";

test("at fires once", () => {
  expect(nextFire({ type: "at", at: 100 }, "UTC", 50)).toBe(100);
  expect(nextFire({ type: "at", at: 100 }, "UTC", 100)).toBeNull();
});
test("every steps from the anchor without drift", () => {
  const t = { type: "every", every_secs: 60, anchor: 1000 } as const;
  expect(nextFire(t, "UTC", 500)).toBe(1000);
  expect(nextFire(t, "UTC", 1000)).toBe(1060);
  expect(nextFire(t, "UTC", 1119)).toBe(1120);
});
test("cron in a zone", () => {
  const from = Date.UTC(2026, 11, 18, 0, 0) / 1000;
  expect(nextFire({ type: "cron", cron: "0 9 * * *" }, "Asia/Jerusalem", from)).toBe(Date.UTC(2026, 11, 18, 7, 0) / 1000);
});
test("snooze", () => {
  expect(parseSnooze("10m", 100)).toBe(700);
  expect(parseSnooze("1h", 0)).toBe(3600);
  expect(parseSnooze("x", 0)).toBeNull();
  expect(parseSnooze("tomorrow", 0)).toBeGreaterThan(0);
});
