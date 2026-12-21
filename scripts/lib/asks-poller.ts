// Polls the selfdetect asks of a remote sandbox and forwards new unresolved ones to the orchestrator inbox.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface Ask { key: string; id?: string; title?: string; reason?: string; suggestedFix?: string; askedAt?: string }
export interface PollOpts {
  url: string;
  statePath: string;
  perTick: number; // max messages per poll
  keep: number; // max remembered keys
  fetchAsks: (url: string) => Promise<Ask[]>;
  send: (text: string) => Promise<void>;
}
export interface PollResult { fetched: number; sent: number; suppressed: number }

export const DEFAULT_URL = "http://127.0.0.1:6724/api/remote/windows-pc/api/sandbox/asks";

function loadSeen(p: string): Record<string, string> {
  try { return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Record<string, string>) : {}; } catch { return {}; }
}
function saveSeen(p: string, seen: Record<string, string>, keep: number): void {
  const entries = Object.entries(seen).sort((a, b) => a[1].localeCompare(b[1])).slice(-keep);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p + ".tmp", JSON.stringify(Object.fromEntries(entries)));
  renameSync(p + ".tmp", p);
}
const line = (a: Ask) => `- ${a.title ?? a.id ?? a.key}${a.reason ? `: ${a.reason}` : ""}${a.suggestedFix ? ` (fix: ${a.suggestedFix})` : ""} [${a.key}]`;

export async function pollOnce(o: PollOpts): Promise<PollResult> {
  const asks = await o.fetchAsks(o.url);
  const seen = loadSeen(o.statePath);
  const fresh = asks.filter((a) => a.key && !(a.key in seen));
  const now = new Date().toISOString();
  const batch = fresh.slice(0, o.perTick);
  const rest = fresh.length - batch.length;
  if (fresh.length === 0) return { fetched: asks.length, sent: 0, suppressed: 0 };
  const text = `selfdetect: ${fresh.length} new unresolved ask(s) on windows-pc\n${batch.map(line).join("\n")}${rest > 0 ? `\n(+${rest} more, not listed)` : ""}`;
  await o.send(text); // throws before state is saved, so a failed send retries next poll
  for (const a of fresh) seen[a.key] = now; // capped ones are marked seen too: no flood later
  saveSeen(o.statePath, seen, o.keep);
  return { fetched: asks.length, sent: batch.length, suppressed: rest };
}
