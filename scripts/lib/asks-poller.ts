import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface Ask {
  key: string;
  id?: string;
  title?: string;
  reason?: string;
  suggestedFix?: string;
  askedAt?: string;
  rolloutStatus?: string;
}

export interface PollOpts {
  url: string;
  statePath: string;
  perTick: number;
  keep: number;
  now?: () => number;
  fetchAsks: (url: string) => Promise<Ask[]>;
  send: (text: string) => Promise<void>;
}

export interface PollResult { fetched: number; sent: number; suppressed: number }

export const DEFAULT_URL = "http://127.0.0.1:6724/api/remote/windows-pc/api/sandbox/asks";

function loadSeen(path: string): Record<string, string> {
  if (!existsSync(path)) {
    return {};
  }
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("expected an object map");
    }
    const seen = parsed as Record<string, unknown>;
    for (const [key, value] of Object.entries(seen)) {
      if (key.length === 0 || typeof value !== "string") {
        throw new Error(`invalid entry for ${key || "empty key"}`);
      }
    }
    return seen as Record<string, string>;
  } catch (error) {
    throw new Error(`asks poller state unreadable at ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function saveSeen(path: string, seen: Record<string, string>, keep: number): void {
  const entries = Object.entries(seen).sort((a, b) => a[1].localeCompare(b[1])).slice(-keep);
  mkdirSync(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, `${JSON.stringify(Object.fromEntries(entries))}\n`);
  renameSync(temporaryPath, path);
}

function line(ask: Ask): string {
  const title = ask.title ?? ask.id ?? ask.key;
  const reason = ask.reason ? `: ${ask.reason}` : "";
  const fix = ask.suggestedFix ? ` (fix: ${ask.suggestedFix})` : "";
  return `- ${title}${reason}${fix} [${ask.key}]`;
}

const SHA_GRACE_MS = 15 * 60_000;

function isShaMismatch(ask: Ask): boolean {
  return ask.id === "sha:deployed-behind-master"
    || ask.title?.replace(/^\[host-services\]\s*/, "") === "Deployed sha differs from master";
}

function askTime(ask: Ask): number {
  return Date.parse(ask.askedAt ?? ask.key.split("@")[1] ?? "");
}

// /asks lists unresolved findings. A failed Helm rollout is a separate finding.
// Keep both source keys so a later poll with only one source cannot replay its copy.
function eligible(asks: Ask[], seen: Record<string, string>, now: number): { fresh: Ask[]; aliasesAdded: boolean } {
  const copies = asks.filter((a) => isShaMismatch(a) && (!a.rolloutStatus || ["pending", "running", "failed"].includes(a.rolloutStatus)));
  const failures = asks.filter((a) => a.id === "failed-rollout:helm");
  const actionable = copies.some((ask) => {
    if (ask.rolloutStatus === "failed") { return true; }
    const since = askTime(ask);
    // An older open failure is not evidence that this rollout failed.
    if (!ask.rolloutStatus && failures.some((failure) => askTime(failure) >= since)) { return true; }
    return now - since > SHA_GRACE_MS;
  });
  const keys = copies.map((ask) => ask.key.replace(/^host-services:/, ""));
  const sentKey = keys.flatMap((key) => [key, `host-services:${key}`]).find((key) => key in seen);
  // A source that appears late can have a different timestamp in its key. Remember
  // that alias while the two feeds overlap, even on a poll that sends nothing.
  let aliasesAdded = false;
  if (sentKey) {
    for (const key of keys) {
      if (!(key in seen)) {
        seen[key] = seen[sentKey]!;
        aliasesAdded = true;
      }
    }
  }
  const mismatch = !sentKey && actionable ? copies[0] : undefined;
  const fresh = asks.filter((a) => isShaMismatch(a) ? a === mismatch : !(a.key in seen));
  return { fresh, aliasesAdded };
}

export async function pollOnce(options: PollOpts): Promise<PollResult> {
  if (!Number.isInteger(options.perTick) || options.perTick < 1) {
    throw new Error(`asks poller perTick must be a positive integer, received ${options.perTick}`);
  }
  if (!Number.isInteger(options.keep) || options.keep < 1) {
    throw new Error(`asks poller keep must be a positive integer, received ${options.keep}`);
  }
  const asks = await options.fetchAsks(options.url);
  const seen = loadSeen(options.statePath);
  const now = options.now?.() ?? Date.now();
  const { fresh, aliasesAdded } = eligible(asks.filter((ask) => ask.key), seen, now);
  if (fresh.length === 0) {
    if (aliasesAdded) { saveSeen(options.statePath, seen, options.keep); }
    return { fetched: asks.length, sent: 0, suppressed: 0 };
  }
  const batch = fresh.slice(0, options.perTick);
  const suppressed = fresh.length - batch.length;
  const heading = `selfdetect: ${fresh.length} new unresolved ask(s) on windows-pc (source=${options.url}, fetched=${asks.length}, delivered=${batch.length})`;
  const suffix = suppressed > 0 ? `\n(+${suppressed} more, retry next poll)` : "";
  await options.send(`${heading}\n${batch.map(line).join("\n")}${suffix}`);
  const delivered = new Date(now).toISOString();
  for (const ask of batch) {
    seen[ask.key] = delivered;
  }
  if (batch.some(isShaMismatch)) {
    for (const copy of asks.filter(isShaMismatch)) {
      if (copy.key) { seen[copy.key.replace(/^host-services:/, "")] = delivered; }
    }
  }
  saveSeen(options.statePath, seen, options.keep);
  return { fetched: asks.length, sent: batch.length, suppressed };
}

/** Merge the dispatcher /asks list with the host-services findings; host keys get a `host-services:` prefix so seen.json tracks them. */
export function withHostServices(main: Ask[], host: Ask[]): Ask[] {
  const tagged = host.filter((a) => a.key).map((a) => ({ ...a, key: a.key.startsWith("host-services:") ? a.key : `host-services:${a.key}`, title: `[host-services] ${a.title ?? a.id ?? a.key}` }));
  return [...main, ...tagged];
}

/** Heartbeat: written after every successful poll tick so a separate watcher can tell a dead poller from a quiet one. */
export function writeHeartbeat(path: string, now: Date = new Date()): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ at: now.toISOString(), pid: process.pid }) + "\n");
  renameSync(tmp, path);
}

/** Returns an alert text when the heartbeat is missing, unreadable or older than maxAgeMs; null when alive. */
export function heartbeatAlert(path: string, maxAgeMs: number, now: Date = new Date()): string | null {
  if (!existsSync(path)) return `asks poller is dead: no heartbeat at ${path}`;
  try {
    const at = Date.parse((JSON.parse(readFileSync(path, "utf8")) as { at?: string }).at ?? "");
    if (Number.isNaN(at)) return `asks poller heartbeat unreadable at ${path}`;
    const age = now.getTime() - at;
    return age > maxAgeMs ? `asks poller is dead: last heartbeat ${Math.round(age / 1000)}s ago (limit ${Math.round(maxAgeMs / 1000)}s)` : null;
  } catch {
    return `asks poller heartbeat unreadable at ${path}`;
  }
}
