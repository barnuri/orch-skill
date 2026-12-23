// One eligibility rule for "this requirement's change is published AND merged on its target" (F29).
// An open PR is pending until the head, or its squash/rebase equivalent, is on the target. Unknown fails closed.
import { spawnSync } from "node:child_process";
import { loadQueue, saveQueue, updateQueue, type DeliveryEntry } from "./queue.ts";

/** Entry still blocks verification/assignment: queued, grouped, refused, or published by PR and not confirmed merged. */
export function entryPending(e: DeliveryEntry): boolean {
  if (e.state === "queued" || e.state === "grouped" || e.state === "refused") return true;
  if (e.state !== "delivered") return true; // unknown state: fail closed
  if (e.merged_at) return false;
  return true; // delivered without merge evidence (open PR or unknown facts): pending
}

/** Bound for every spawned git or forge call of the refresh. */
export const TRANSPORT_TIMEOUT_MS = 20000;

export type GitSync = (cwd: string, cmd: string[]) => { code: number; out: string };
const realGit: GitSync = (cwd, cmd) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8", timeout: TRANSPORT_TIMEOUT_MS });
  return { code: r.status ?? 1, out: (r.stdout ?? "").trim() };
};

/** Authoritative PR facts (from the forge). Injected: this module never touches the network. */
export interface PrFacts { state: string; head: string; base: string; merge_commit: string | null }
export type PrLookup = (e: DeliveryEntry) => PrFacts | null;

/**
 * True only with remote evidence. A remote target (origin/<target>) is required; a local branch or matching
 * files never count. Either the published head is an ancestor of the remote target, or an authoritative merged
 * PR matches head and base and its merge (squash) revision is on the remote target.
 */
export function mergedOnTarget(e: DeliveryEntry, git: GitSync = realGit, pr?: PrLookup): boolean {
  const head = e.published_head, target = e.target_branch;
  if (!head || !target || !e.repo) return false;
  const ref = `origin/${target}`;
  if (git(e.repo, ["git", "rev-parse", "--verify", "-q", `${ref}^{commit}`]).code !== 0) return false;
  if (git(e.repo, ["git", "merge-base", "--is-ancestor", head, ref]).code === 0) return true;
  let facts: PrFacts | null = null;
  try { facts = pr ? pr(e) : null; } catch { facts = null; }
  if (!facts || facts.state.toUpperCase() !== "MERGED" || facts.head !== head || facts.base !== target || !facts.merge_commit) return false;
  return git(e.repo, ["git", "merge-base", "--is-ancestor", facts.merge_commit, ref]).code === 0;
}

/** Pending after in-memory confirmation. Pure read: never writes the queue. */
function stillPending(e: DeliveryEntry, git?: GitSync, pr?: PrLookup): boolean {
  if (!entryPending(e)) return false;
  return !(e.state === "delivered" && mergedOnTarget(e, git, pr));
}

/**
 * Explicit write step (not called on reads): persist merged_at for confirmed entries. Throws on an unreadable queue.
 * Network/git checks run on a snapshot with no lock; the write reloads under the queue lock and touches only entries
 * whose identity (state, head, target, repo, pr_url) is unchanged and that have no merged_at yet. `run` limits scope.
 */
export function reconcileMerged(home: string, now = new Date().toISOString(), git: GitSync = realGit, pr?: PrLookup, run?: string): void {
  const snap = loadQueue(home);
  const proven: DeliveryEntry[] = [];
  for (const e of Object.values(snap.entries)) {
    if (run && e.run !== run) continue;
    if (e.state === "delivered" && !e.merged_at && mergedOnTarget(e, git, pr)) proven.push(e);
  }
  if (proven.length === 0) return;
  updateQueue(home, (q) => {
    let changed = false;
    for (const p of proven) {
      const c = q.entries[p.key];
      if (!c || c.state !== "delivered" || c.merged_at) continue;
      if (c.published_head !== p.published_head || c.target_branch !== p.target_branch || c.repo !== p.repo || (c.pr_url ?? null) !== (p.pr_url ?? null)) continue;
      q.entries[p.key] = { ...c, merged_at: now }; changed = true;
    }
    return changed;
  });
}

/** This run's pending entries. Read-only. An unreadable queue throws: callers must fail closed, not treat it as empty. */
export function pendingEntries(home: string, runId: string, git?: GitSync, pr?: PrLookup): DeliveryEntry[] {
  return Object.values(loadQueue(home).entries).filter((e) => e.run === runId && stillPending(e, git, pr));
}

/** Transport for forge metadata: returns the JSON text of `ghx pr view <url> --json ...`, or null. Injected in tests. */
export type PrTransport = (prUrl: string, cwd: string) => string | null;
export const ghxTransport: PrTransport = (prUrl, cwd) => {
  const r = spawnSync("ghx", ["pr", "view", prUrl, "--json", "state,headRefOid,baseRefName,mergeCommit"], { cwd, encoding: "utf8", timeout: TRANSPORT_TIMEOUT_MS });
  return r.status === 0 ? (r.stdout ?? "") : null;
};

/** Production PrLookup over the existing PR metadata (pr_url). Parse failure or transport failure = no facts (pending). */
export function transportPrLookup(transport: PrTransport = ghxTransport): PrLookup {
  return (e) => {
    if (!e.pr_url || !e.repo) return null;
    const raw = transport(e.pr_url, e.repo);
    if (!raw) return null;
    try {
      const j = JSON.parse(raw);
      return { state: String(j.state ?? ""), head: String(j.headRefOid ?? ""), base: String(j.baseRefName ?? ""), merge_commit: j.mergeCommit?.oid ?? null };
    } catch { return null; }
  };
}

/**
 * Explicit, impure refresh step (never called from classification): fetch the target so a squash merge is visible,
 * then confirm and persist merged_at. Fetch failure leaves the stale ref: entries stay pending unless already proven.
 */
export function refreshMergeEvidence(home: string, opts: { git?: GitSync; transport?: PrTransport; now?: string; run?: string } = {}): void {
  const git = opts.git ?? realGit;
  const q = loadQueue(home);
  const seen = new Set<string>();
  for (const e of Object.values(q.entries)) {
    if (opts.run && e.run !== opts.run) continue;
    if (e.state !== "delivered" || e.merged_at || !e.repo || !e.target_branch) continue;
    const k = `${e.repo}\0${e.target_branch}`;
    if (seen.has(k)) continue;
    seen.add(k);
    git(e.repo, ["git", "fetch", "--quiet", "origin", e.target_branch]);
  }
  reconcileMerged(home, opts.now, git, transportPrLookup(opts.transport), opts.run);
}
