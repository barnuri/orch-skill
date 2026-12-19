/** Pure helpers for reminder conditions: duration, JSON path and date reading. No I/O. */

const UNIT = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 } as const;

/** 30s, 5m, 12h, 3d, 2w -> seconds; null otherwise. */
export function durationSecs(text: string): number | null {
  const m = /^(\d+)([smhdw])$/.exec(text);
  return m === null ? null : Number(m[1]) * UNIT[m[2] as keyof typeof UNIT];
}

type Seg = { key: string | null; index: number | "*" | null };

function segments(path: string): Seg[] | null {
  const out: Seg[] = [];
  for (const part of path.split(".")) {
    const m = /^([A-Za-z0-9_$-]*)((?:\[(?:\*|\d+)\])*)$/.exec(part);
    if (m === null || (m[1] === "" && m[2] === "")) return null;
    if (m[1] !== "") out.push({ key: m[1]!, index: null });
    for (const ix of m[2]!.matchAll(/\[(\*|\d+)\]/g)) out.push({ key: null, index: ix[1] === "*" ? "*" : Number(ix[1]) });
  }
  return out.length > 0 ? out : null;
}

export const validPath = (path: string): boolean => segments(path) !== null;

/** Every value a path like `links.groups[*].lastPostedAt` reaches. */
export function jsonPathValues(root: unknown, path: string): unknown[] {
  const segs = segments(path);
  if (segs === null) return [];
  let cur: unknown[] = [root];
  for (const s of segs) {
    const next: unknown[] = [];
    for (const v of cur) {
      if (s.key !== null) {
        if (v !== null && typeof v === "object" && !Array.isArray(v) && s.key in (v as object)) next.push((v as Record<string, unknown>)[s.key]);
      } else if (Array.isArray(v)) {
        if (s.index === "*") next.push(...v);
        else if (s.index !== null && s.index < v.length) next.push(v[s.index]);
      }
    }
    cur = next;
  }
  return cur;
}

/** ISO string or epoch (seconds or milliseconds) -> epoch seconds; null when not a date. */
export function toEpochSecs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1e11 ? Math.floor(v / 1000) : Math.floor(v);
  if (typeof v === "string" && v.trim() !== "") {
    if (/^\d+$/.test(v.trim())) return toEpochSecs(Number(v));
    const t = Date.parse(v);
    return Number.isFinite(t) ? Math.floor(t / 1000) : null;
  }
  return null;
}
