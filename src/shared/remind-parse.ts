/** Turns an English or Hebrew "when" phrase into a fixed reminder trigger. Unparseable input is an error, never a guess. */
import { DEFAULT_HOUR, DEFAULT_TZ } from "./reminder";
import type { ReminderTrigger } from "./types/schedule";

export type ParseResult = { ok: true; trigger: ReminderTrigger } | { ok: false; error: string };

const UNIT: Record<string, number> = {
  second: 1, seconds: 1, sec: 1, secs: 1, minute: 60, minutes: 60, min: 60, mins: 60, hour: 3600, hours: 3600, hr: 3600, hrs: 3600,
  day: 86400, days: 86400, week: 604800, weeks: 604800,
  s: 1, m: 60, h: 3600, d: 86400, w: 604800,
  "שניה": 1, "שניות": 1, "דקה": 60, "דקות": 60, "שעה": 3600, "שעות": 3600, "יום": 86400, "ימים": 86400, "שבוע": 604800, "שבועות": 604800,
};
const DOW: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
  "ראשון": 0, "שני": 1, "שלישי": 2, "רביעי": 3, "חמישי": 4, "שישי": 5, "שבת": 6,
};

function parts(ms: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number } {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ms))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return { y: o.year!, mo: o.month!, d: o.day!, h: o.hour!, mi: o.minute! };
}

/** Epoch seconds of a wall-clock time in a zone. */
export function zonedEpoch(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let t = guess;
  for (let i = 0; i < 3; i++) {
    const p = parts(t, tz);
    const shown = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi);
    t += guess - shown;
  }
  return Math.floor(t / 1000);
}

function timeOf(text: string): { h: number; mi: number } | null | undefined {
  // undefined = no time given, null = bad time
  const t = text.trim();
  if (t === "") return undefined;
  const m = /^(?:at\s+|ב-?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(t);
  if (m === null) return null;
  let h = Number(m[1]);
  const mi = m[2] === undefined ? 0 : Number(m[2]);
  if (m[3] !== undefined) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3] === "pm" ? 12 : 0);
  }
  return h > 23 || mi > 59 ? null : { h, mi };
}

function addDays(y: number, mo: number, d: number, n: number): { y: number; mo: number; d: number } {
  const x = new Date(Date.UTC(y, mo - 1, d + n));
  return { y: x.getUTCFullYear(), mo: x.getUTCMonth() + 1, d: x.getUTCDate() };
}

function duration(text: string): number | null {
  const m = /^(\d+)\s*([^\d\s]+)$/.exec(text.trim());
  if (m === null) return null;
  const u = UNIT[m[2]!];
  return u === undefined || Number(m[1]) <= 0 ? null : Number(m[1]) * u;
}

export function parseWhen(input: string, tz: string = DEFAULT_TZ, nowMs: number = Date.now()): ParseResult {
  const bad = (why: string): ParseResult => ({ ok: false, error: `cannot parse "${input}": ${why}` });
  const text = input.trim().toLowerCase().replace(/\s+/g, " ");
  const now = Math.floor(nowMs / 1000);
  const today = parts(nowMs, tz);
  const atTime = (day: { y: number; mo: number; d: number }, tm: { h: number; mi: number }): ParseResult => {
    const at = zonedEpoch(day.y, day.mo, day.d, tm.h, tm.mi, tz);
    return at <= now ? bad("that time is in the past") : { ok: true, trigger: { type: "at", at } };
  };
  let m: RegExpExecArray | null;

  if ((m = /^(?:in |בעוד )(\d+)\s*(\S+)$/.exec(text))) {
    const secs = duration(`${m[1]} ${m[2]}`);
    return secs === null ? bad("unknown duration unit") : { ok: true, trigger: { type: "at", at: now + secs } };
  }
  if ((m = /^(?:every |כל )(.+)$/.exec(text))) {
    const rest = m[1]!;
    if (rest === "day" || rest === "יום") return { ok: true, trigger: { type: "cron", cron: `0 ${DEFAULT_HOUR} * * *` } };
    if (rest === "week" || rest === "שבוע") return { ok: true, trigger: { type: "cron", cron: `0 ${DEFAULT_HOUR} * * 1` } };
    const secs = duration(rest) ?? (UNIT[rest] ?? null);
    if (secs !== null) return { ok: true, trigger: { type: "every", every_secs: secs, anchor: now + secs } };
    const dm = /^(\S+?)(?: (.+))?$/.exec(rest)!;
    const dow = DOW[dm[1]!.replace(/^יום /, "")];
    const tm = timeOf(dm[2] ?? "");
    if (dow !== undefined && tm !== null) {
      const t = tm ?? { h: DEFAULT_HOUR, mi: 0 };
      return { ok: true, trigger: { type: "cron", cron: `${t.mi} ${t.h} * * ${dow}` } };
    }
    if (rest === "day" || rest === "יום") return { ok: true, trigger: { type: "cron", cron: `0 ${DEFAULT_HOUR} * * *` } };
    const dt = /^day (.+)$/.exec(rest);
    const dtm = dt === null ? null : timeOf(dt[1]!);
    if (dtm) return { ok: true, trigger: { type: "cron", cron: `${dtm.mi} ${dtm.h} * * *` } };
    return bad("expected a duration (every 7 days) or a weekday (every monday 9:00)");
  }
  if ((m = /^(?:on )?(\d{4})-(\d{2})-(\d{2})(?:[ t](.+))?$/.exec(text))) {
    const tm = timeOf(m[4] ?? "");
    if (tm === null) return bad("bad time");
    const day = { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]) };
    if (day.mo < 1 || day.mo > 12 || day.d < 1 || day.d > 31) return bad("bad date");
    return atTime(day, tm ?? { h: DEFAULT_HOUR, mi: 0 });
  }
  if ((m = /^(tomorrow|today|מחר|היום)(?: (.+))?$/.exec(text))) {
    const tm = timeOf(m[2] ?? "");
    if (tm === null) return bad("bad time");
    const offset = m[1] === "tomorrow" || m[1] === "מחר" ? 1 : 0;
    return atTime(addDays(today.y, today.mo, today.d, offset), tm ?? { h: DEFAULT_HOUR, mi: 0 });
  }
  return bad("try 'tomorrow 9am', 'in 2 hours', 'on 2026-12-25 10:00', 'every 7 days' or 'every monday 9:00'");
}
