/** Offline only. Read an integrity-checked restore, never bootstrap or migrate an orch home. */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NODE_STATUSES } from "../shared/types/node-status";
import { RUN_STATUSES } from "../shared/types/run-status";
import { MIGRATIONS } from "./chats/migrations";
import { isRunId } from "./runs/run-id";

interface ShadowRow {
  kind: string;
  key: string;
  version: string;
  status: string;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function row(kind: string, key: unknown, value: unknown, status = "present"): ShadowRow {
  return { kind, key: digest(key), version: digest(value), status };
}

function checked(status: unknown, allowed: readonly string[]): string {
  if (typeof status !== "string" || !allowed.includes(status)) throw new Error("Unknown shadow status");
  return status;
}

function chatRows(home: string): ShadowRow[] {
  // ChatStore migrates on open. Use a single read transaction instead.
  const db = new Database(join(home, "chats.db"), { readonly: true });
  try {
    return db.transaction(() => {
      const versions = db.query<{ version: number }, []>("SELECT version FROM schema_migrations ORDER BY version").all();
      if (versions.length !== MIGRATIONS.length || versions.some((v, i) => v.version !== i + 1)) {
        throw new Error("Incompatible chat schema");
      }
      const rows = [row("schema", "chats", versions)];
      for (const [table, statuses] of [
        ["chats", ["idle", "running"]],
        ["messages", ["pending", "streaming", "done", "error", "stopped"]],
        ["chat_queue", ["queued", "running", "sent", "cancelled"]],
        ["projects", []], ["attachments", []],
      ] as const) {
        for (const item of db.query<{ id: string; state: string; status: string }, []>(`SELECT * FROM ${table}`).iterate()) {
          const status = statuses.length ? checked(table === "chat_queue" ? item.state : item.status, statuses) : "present";
          rows.push(row(table, item.id, item, status));
        }
      }
      return rows;
    })();
  } finally {
    db.close();
  }
}

function entries(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).map(entry => {
    if (!entry.isDirectory() || !isRunId(entry.name)) throw new Error("Invalid restore entry");
    return entry.name;
  }).sort();
}

export function orchShadow(home: string): ShadowRow[] {
  const rows = chatRows(home);
  const runs = join(home, "runs");
  for (const id of entries(runs)) {
    const run = JSON.parse(readFileSync(join(runs, id, "state.json"), "utf8"));
    if (run.run_id !== id || !Array.isArray(run.nodes)) throw new Error("Invalid restored run");
    rows.push(row("run", id, run, checked(run.status, RUN_STATUSES)));
    for (const node of run.nodes) {
      if (typeof node.id !== "string" || !node.id) throw new Error("Invalid restored node");
      rows.push(row("node", [id, node.id], node, checked(node.status, NODE_STATUSES)));
    }
  }
  const schedules = join(home, "schedules");
  for (const id of existsSync(schedules) ? entries(schedules) : []) {
    const schedule = JSON.parse(readFileSync(join(schedules, id, "schedule.json"), "utf8"));
    if (schedule.id !== id || typeof schedule.enabled !== "boolean") throw new Error("Invalid restored schedule");
    rows.push(row("schedule", id, schedule, schedule.enabled ? "enabled" : "disabled"));
  }
  if (new Set(rows.map(r => r.kind + r.key)).size !== rows.length) throw new Error("Duplicate shadow key");
  return rows.sort((a, b) => (a.kind + a.key).localeCompare(b.kind + b.key));
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3 || !process.argv[2]) throw new Error();
    console.log(JSON.stringify(orchShadow(process.argv[2])));
  } catch {
    console.error("Cannot export restored orch home. Check integrity and versions.");
    process.exitCode = 1;
  }
}
