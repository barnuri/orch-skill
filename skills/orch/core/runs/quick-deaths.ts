// Quick deaths: node attempts that died (error, stopped, or the early-end error) less than QUICK_DEATH_SECS after
// they started running. Pure functions over state.json and events.jsonl; the run retro and the profile breaker use them.

export const QUICK_DEATH_SECS = 60;
/** The node error `run sync` sets when a job exits without writing handoff.md. */
export const EARLY_END_ERROR = "ended early without handoff";

const BUSY = new Set(["running", "starting"]);
const STATUS_KINDS = new Set(["status", "started", "retry", "resumed", "add"]);

export interface TimelineEvent { at: string; kind: string; node?: string | null; from?: string | null; to?: string | null; note?: string | null; by?: string | null; line: number }
export interface StatusPoint { t: number; to: string; line: number; note: string | null }
export interface QuickDeath { node: string; profile: string | null; secs: number; line: number; at: string; error: string }

const ms = (iso: unknown): number | null => {
  if (!iso) return null;
  const t = Date.parse(String(iso));
  return Number.isNaN(t) ? null : t;
};

// Per-node status changes in time order, from the events (falls back to the node's own start/finish).
export function nodeTimelines(state: any, events: TimelineEvent[]): Map<string, StatusPoint[]> {
  const map = new Map<string, StatusPoint[]>();
  for (const e of events) {
    if (!e.node || !e.to || !STATUS_KINDS.has(e.kind)) continue;
    const t = ms(e.at);
    if (t === null) continue;
    const list = map.get(e.node) ?? [];
    list.push({ t, to: e.to, line: e.line, note: e.note ?? null });
    map.set(e.node, list);
  }
  for (const n of state.nodes ?? []) {
    if (map.has(n.id)) continue;
    const list: StatusPoint[] = [];
    const c = ms(n.created), s = ms(n.started_at ?? n.started), f = ms(n.finished_at ?? n.finished);
    if (c !== null) list.push({ t: c, to: "waiting", line: 0, note: null });
    if (s !== null) list.push({ t: s, to: "running", line: 0, note: null });
    if (f !== null) list.push({ t: f, to: String(n.status ?? "done"), line: 0, note: n.error ?? null });
    map.set(n.id, list);
  }
  for (const list of map.values()) list.sort((a, b) => a.t - b.t);
  return map;
}

const firstLine = (s: unknown): string => String(s ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";

// The attempt (archived or current) that finished closest to `t`: its profile and error describe that death.
function attemptAt(n: any, t: number): any {
  if (!n) return null;
  let best: any = null, gap = Infinity;
  for (const a of [...((n.attempts ?? []) as any[]), n]) {
    const f = ms(a.finished_at ?? a.finished);
    if (f === null) continue;
    const d = Math.abs(f - t);
    if (d < gap) { gap = d; best = a; }
  }
  return best ?? n;
}

const died = (p: StatusPoint): boolean => /^(error|stopped)$/.test(p.to) || String(p.note ?? "").includes(EARLY_END_ERROR);

export function quickDeaths(state: any, events: TimelineEvent[], tl: Map<string, StatusPoint[]> = nodeTimelines(state, events)): QuickDeath[] {
  const byId = new Map(((state.nodes ?? []) as any[]).map((n) => [n.id, n]));
  const out: QuickDeath[] = [];
  for (const [id, list] of tl) {
    let busySince: number | null = null;
    for (let i = 0; i < list.length; i++) {
      const x = list[i]!, next = list[i + 1];
      // A run of busy entries (status running, then started running) is one attempt, timed from its first entry.
      if (BUSY.has(x.to)) busySince = busySince ?? x.t;
      else busySince = null;
      if (busySince === null || !next || !died(next) || next.t - busySince >= QUICK_DEATH_SECS * 1000) continue;
      const n = byId.get(id);
      const a = attemptAt(n, next.t);
      out.push({
        node: id,
        profile: a?.profile ?? n?.profile ?? null,
        secs: Math.max(0, Math.round((next.t - busySince) / 1000)),
        line: next.line,
        at: new Date(next.t).toISOString().replace(/\.\d{3}Z$/, "Z"),
        error: firstLine(next.note) || firstLine(a?.error) || firstLine(((a?.log_tail ?? []) as string[]).slice(-1)[0]),
      });
    }
  }
  return out;
}
