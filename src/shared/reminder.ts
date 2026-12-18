/** Next-fire math and action names for reminders. */
import { cronNextIn } from "./cron-next";
import type { ReminderTrigger } from "./types/schedule";

export const REMINDER_ACTIONS = ["done", "snooze", "do"] as const;
export type ReminderAction = (typeof REMINDER_ACTIONS)[number];
export const SNOOZE_PRESETS = ["10m", "1h", "tomorrow"] as const;
export const DEFAULT_TZ = "Asia/Jerusalem";
export const DEFAULT_HOUR = 9;

/** Next fire strictly after `from` (epoch seconds), or null when the trigger never fires again. */
export function nextFire(trigger: ReminderTrigger, tz: string, from: number): number | null {
  if (trigger.type === "at") {
    return trigger.at > from ? trigger.at : null;
  }
  if (trigger.type === "every") {
    if (!(trigger.every_secs > 0)) return null;
    if (from < trigger.anchor) return trigger.anchor;
    const n = Math.floor((from - trigger.anchor) / trigger.every_secs) + 1;
    return trigger.anchor + n * trigger.every_secs;
  }
  return cronNextIn(trigger.cron, from, tz);
}

/** Parses 10m, 1h, 2d, 30s into seconds; null for anything else. */
export function parseSnooze(text: string, now: number, tz: string = DEFAULT_TZ): number | null {
  if (text === "tomorrow") {
    return cronNextIn(`0 ${DEFAULT_HOUR} * * *`, now + 3600, tz) ?? null;
  }
  const m = /^(\d+)([smhd])$/.exec(text);
  if (m === null) return null;
  const mult = { s: 1, m: 60, h: 3600, d: 86400 }[m[2] as "s" | "m" | "h" | "d"];
  return now + Number(m[1]) * mult;
}
