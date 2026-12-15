import { expect, test } from "bun:test";
import { activityLabel } from "./task-view";

test("a running task shows minutes since its last activity", () => {
  const now = Date.parse("2026-12-15T10:00:00Z");
  expect(activityLabel({ state: "running", last_activity: "2026-12-15T09:56:00Z" }, now)).toBe("last activity 4m ago");
  expect(activityLabel({ state: "queued", last_activity: "2026-12-15T09:56:00Z" }, now)).toBeNull();
  expect(activityLabel({ state: "running", last_activity: null }, now)).toBeNull();
});
