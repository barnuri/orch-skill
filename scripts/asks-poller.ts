#!/usr/bin/env bun
// Unattended consumer of the agent-sandbox self-detect asks. Poll once (run it from cron / an orch schedule):
//   bun scripts/asks-poller.ts [--url URL] [--run RUN_ID] [--cap N] [--dry-run]
// New unresolved asks go to the active run's orchestrator with `dispatch.ts msg send`. Deduped by ask id+key
// (state: <home>/asks-poller/seen.json, written by this script only), capped per poll. Cross-platform, Bun only.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Ask { id: string; key?: string; title?: string; action?: string; reason?: string; suggestedFix?: string; taskIds?: string[]; askedAt?: string }
export const DEFAULT_URL = "http://127.0.0.1:6724/api/remote/windows-pc/api/sandbox/asks";
const SEEN_CAP = 500;

export const askSig = (a: Ask): string => `${a.id}|${a.key ?? a.askedAt ?? ""}`;

/** New asks (not in `seen`), at most `cap`; the rest are counted and stay unseen for the next poll. */
export function pickNew(asks: Ask[], seen: Record<string, string>, cap: number): { send: Ask[]; held: number } {
  const fresh = asks.filter((a) => typeof a?.id === "string" && seen[a.id] !== askSig(a));
  return { send: fresh.slice(0, cap), held: Math.max(0, fresh.length - cap) };
}

export function formatAsk(a: Ask): string {
  const text = `[asks-poller: selfdetect ask ${a.id}] ${a.title ?? a.action ?? "ask"}: ${a.reason ?? ""}${a.suggestedFix ? ` Fix: ${a.suggestedFix}` : ""}${a.taskIds?.length ? ` Tasks: ${a.taskIds.join(",")}` : ""}`;
  return text.slice(0, 1500);
}

const home = () => process.env.HARNESS_ORCH_HOME ?? join(homedir(), ".harness-orch");
const seenPath = () => join(home(), "asks-poller", "seen.json");
function loadSeen(): Record<string, string> {
  try { return JSON.parse(readFileSync(seenPath(), "utf8")); } catch { return {}; }
}
function saveSeen(s: Record<string, string>): void {
  const keys = Object.keys(s);
  for (const k of keys.slice(0, Math.max(0, keys.length - SEEN_CAP))) delete s[k];
  mkdirSync(join(home(), "asks-poller"), { recursive: true });
  const tmp = `${seenPath()}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(s));
  renameSync(tmp, seenPath());
}

/** Newest run whose state.json says running. */
export function activeRun(): string | null {
  const dir = join(home(), "runs");
  if (!existsSync(dir)) return null;
  let best: { id: string; t: number } | null = null;
  for (const id of readdirSync(dir)) {
    try {
      const st = JSON.parse(readFileSync(join(dir, id, "state.json"), "utf8"));
      if (st.status !== "running") continue;
      const t = Date.parse(st.updated_at ?? st.created_at ?? "") || 0;
      if (!best || t > best.t) best = { id, t };
    } catch { /* skip */ }
  }
  return best?.id ?? null;
}

export async function poll(opts: { url: string; run?: string; cap: number; dryRun: boolean; send?: (run: string, text: string) => Promise<boolean> }): Promise<{ sent: number; held: number; open: number; error?: string }> {
  let body: any;
  try {
    const r = await fetch(opts.url, { signal: AbortSignal.timeout(15000) });
    body = await r.json();
    if (!r.ok || body?.error) return { sent: 0, held: 0, open: 0, error: String(body?.error ?? `HTTP ${r.status}`) };
  } catch (e) {
    return { sent: 0, held: 0, open: 0, error: String((e as Error).message) };
  }
  const asks: Ask[] = Array.isArray(body?.asks) ? body.asks : [];
  const seen = loadSeen();
  const { send, held } = pickNew(asks, seen, opts.cap);
  if (send.length === 0) return { sent: 0, held, open: asks.length };
  const run = opts.run ?? activeRun();
  if (!run) return { sent: 0, held, open: asks.length, error: "no active run" };
  const dispatch = join(import.meta.dir, "..", "skills", "orch", "scripts", "dispatch.ts");
  const sendFn = opts.send ?? (async (r: string, t: string) => (await Bun.spawn(["bun", dispatch, "msg", "send", r, "--to", "orch", "--from", "orch", t], { stdout: "ignore", stderr: "ignore" }).exited) === 0);
  let sent = 0;
  for (const a of send) {
    if (opts.dryRun) { console.log(formatAsk(a)); continue; }
    if (await sendFn(run, formatAsk(a))) { seen[a.id] = askSig(a); sent++; }
  }
  if (!opts.dryRun) saveSeen(seen);
  return { sent, held, open: asks.length };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const val = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const res = await poll({ url: val("--url") ?? process.env.ASKS_URL ?? DEFAULT_URL, run: val("--run"), cap: Number(val("--cap") ?? 3), dryRun: args.includes("--dry-run") });
  console.log(JSON.stringify(res));
  process.exit(res.error ? 1 : 0);
}
