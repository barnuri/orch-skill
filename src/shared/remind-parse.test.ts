import { expect, test } from "bun:test";
import { parseWhen, zonedEpoch } from "./remind-parse";

const TZ = "Asia/Jerusalem";
const NOW = Date.UTC(2026, 11, 18, 10, 0); // 12:00 in Jerusalem
const at = (s: string) => { const r = parseWhen(s, TZ, NOW); return r.ok ? r.trigger : r; };

test("tomorrow defaults to 09:00 local", () => {
  expect(at("tomorrow")).toEqual({ type: "at", at: zonedEpoch(2026, 12, 19, 9, 0, TZ) });
  expect(at("tomorrow")).toEqual({ type: "at", at: Date.UTC(2026, 11, 19, 7, 0) / 1000 });
});
test("tomorrow with a time", () => {
  expect(at("tomorrow 9am")).toEqual({ type: "at", at: Date.UTC(2026, 11, 19, 7, 0) / 1000 });
  expect(at("tomorrow 14:30")).toEqual({ type: "at", at: Date.UTC(2026, 11, 19, 12, 30) / 1000 });
});
test("in N units and absolute date", () => {
  expect(at("in 2 hours")).toEqual({ type: "at", at: NOW / 1000 + 7200 });
  expect(at("in 1m")).toEqual({ type: "at", at: NOW / 1000 + 60 });
  expect(at("in 3h")).toEqual({ type: "at", at: NOW / 1000 + 10800 });
  expect(at("on 2026-12-25 10:00")).toEqual({ type: "at", at: Date.UTC(2026, 11, 25, 8, 0) / 1000 });
});
test("every", () => {
  expect(at("every 7 days")).toEqual({ type: "every", every_secs: 604800, anchor: NOW / 1000 + 604800 });
  expect(at("every monday 9:00")).toEqual({ type: "cron", cron: "0 9 * * 1" });
});
test("hebrew", () => {
  expect(at("מחר")).toEqual({ type: "at", at: Date.UTC(2026, 11, 19, 7, 0) / 1000 });
  expect(at("כל 7 ימים")).toEqual({ type: "every", every_secs: 604800, anchor: NOW / 1000 + 604800 });
});
test("errors, never a guess", () => {
  for (const s of ["", "soonish", "tomorrow 25:00", "in 3 fortnights", "2020-01-01 10:00"]) {
    expect(parseWhen(s, TZ, NOW).ok).toBe(false);
  }
});
test("every day / every week are wall-clock cron at 09:00", () => {
  expect(at("every day")).toEqual({ type: "cron", cron: "0 9 * * *" });
  expect(at("כל יום")).toEqual({ type: "cron", cron: "0 9 * * *" });
  expect(at("every week")).toEqual({ type: "cron", cron: "0 9 * * 1" });
  expect(at("כל שבוע")).toEqual({ type: "cron", cron: "0 9 * * 1" });
});
