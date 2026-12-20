// Durable node-end delivery for `run watch`. Every node that reached done or error gets one message in the
// coordinator inbox (inbox/orch, the existing notify bridge), keyed `<node>#<attempt>:<status>`. The ledger
// runs/<run>/node-end.ledger.json survives a watch restart: a node that ended while no watch ran is sent on
// the next pass, a key already in the ledger is never sent twice, and a message still pending (no ack) is
// re-swept. It only reads this run's state and writes this run's inbox: nothing crosses runs.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadRun, writeJsonAtomic } from "../state/store.ts";
import { coordSweep, inboxFiles, readMsg, tellOrchestrator } from "./inbox.ts";

type Ledger = { seeded?: boolean; sent: Record<string, { at: string; msg: string; skipped?: string }> };
const ledgerFile = (home: string, run: string) => join(home, "runs", run, "node-end.ledger.json");

async function readLedger(home: string, run: string): Promise<Ledger> {
  try {
    const v = JSON.parse(await readFile(ledgerFile(home, run), "utf8"));
    if (v && typeof v === "object" && v.sent && typeof v.sent === "object") return v as Ledger;
  } catch {}
  return { sent: {} };
}

export function nodeEndKey(node: { id: string; status?: string; attempts?: unknown }): string {
  const n = Array.isArray(node.attempts) ? node.attempts.length : 0;
  return `${node.id}#${n}:${node.status}`;
}

// Returns the keys sent on this pass. Unacknowledged (still pending) messages are re-swept every pass.
export async function wakeNodeEnds(home: string, runId: string): Promise<string[]> {
  const run = await loadRun(home, runId);
  if (!run) return [];
  const ledger = await readLedger(home, runId);
  // Atomic seeding: one write records every already-reviewed ending plus `seeded`. A watch killed before
  // that write sees no marker and seeds again; one killed after it never re-seeds (no reviewed flood).
  if (!ledger.seeded && Object.keys(ledger.sent).length === 0) {
    const at = new Date().toISOString();
    for (const n of (run.nodes ?? []) as Array<{ id: string; status?: string; attempts?: unknown; reviewed?: boolean }>) {
      if ((n.status === "done" || n.status === "error") && n.reviewed === true) ledger.sent[nodeEndKey(n)] = { at, msg: "", skipped: "reviewed" };
    }
    ledger.seeded = true;
    await writeJsonAtomic(ledgerFile(home, runId), ledger);
  }
  const sent: string[] = [];
  // Existing inbox texts: a crash between tellOrchestrator and the ledger write must not send twice.
  const existing = new Map<string, string>();
  for (const f of await inboxFiles(home, runId, "orch")) { const m = await readMsg(f); existing.set(String(m.text), m.id); }
  for (const node of (run.nodes ?? []) as Array<{ id: string; status?: string; attempts?: unknown; error?: string | null }>) {
    if (node.status !== "done" && node.status !== "error") continue;
    const key = nodeEndKey(node);
    if (ledger.sent[key]) continue;
    const text = `node-end ${key}${node.error ? `: ${String(node.error).slice(0, 160)}` : ""}`;
    const dup = existing.get(text);
    if (dup) {
      ledger.sent[key] = { at: new Date().toISOString(), msg: dup, skipped: "already-in-inbox" };
      await writeJsonAtomic(ledgerFile(home, runId), ledger);
      continue;
    }
    const res = await tellOrchestrator(home, runId, node.id, text);
    existing.set(text, res.split(" ")[0] ?? "");
    ledger.sent[key] = { at: new Date().toISOString(), msg: res.split(" ")[0] ?? "" };
    await writeJsonAtomic(ledgerFile(home, runId), ledger);
    sent.push(key);
  }
  const pending = [];
  for (const f of await inboxFiles(home, runId, "orch")) {
    const m = await readMsg(f);
    if (m.status === "pending" && m.delivered_at == null) pending.push(m.id);
  }
  if (pending.length) await coordSweep(home, runId);
  return sent;
}
