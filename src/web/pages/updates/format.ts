const DATE = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** "Dec 13, 2026, 08:15" in the viewer's locale; the raw text when it is not a date; a dash when empty. */
export function when(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "—";
  const t = Date.parse(iso);
  return Number.isNaN(t) ? iso : DATE.format(t);
}

export const commitWord = (n: number): string => `${n} ${n === 1 ? "commit" : "commits"}`;
