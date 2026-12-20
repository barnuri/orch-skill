import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname } from "node:path";

export type LockInspection =
  | { readonly state: "free" }
  | { readonly state: "mine" }
  | { readonly state: "live"; readonly pid: number; readonly host: string | null }
  | { readonly state: "stale"; readonly pid: number; readonly host: string }
  | { readonly state: "ambiguous"; readonly reason: string };

/**
 * Single-writer lock shared with the sandbox reconciler (`<home>/sandbox-update/owner.lock`, body {pid,id[,host]}).
 * Fails closed: a file is taken over only when it names THIS host and a dead pid. A pid of another host, a file with
 * no host (the reconciler's format), or an unreadable file is ambiguous and keeps the lock held; an operator clears it.
 * A pid is only meaningful inside one host and one PID namespace (a container or WSL sees a Windows pid as dead).
 */
export class UpdateOwnerLock {
  private readonly id = randomUUID();
  constructor(private readonly path: string, private readonly host: string = hostname()) {}

  private alive(pid: number): boolean {
    try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
  }

  inspect(): LockInspection {
    let text: string;
    try { text = readFileSync(this.path, "utf8"); } catch { return { state: "free" }; }
    let cur: { pid?: unknown; id?: unknown; host?: unknown };
    try { cur = JSON.parse(text); } catch { return { state: "ambiguous", reason: "owner.lock is unreadable" }; }
    if (cur === null || typeof cur !== "object" || typeof cur.pid !== "number" || !Number.isInteger(cur.pid) || cur.pid <= 0) return { state: "ambiguous", reason: "owner.lock has no valid pid" };
    if (cur.id === this.id) return { state: "mine" };
    const host = typeof cur.host === "string" && cur.host !== "" ? cur.host : null;
    if (host === null) return this.alive(cur.pid) ? { state: "live", pid: cur.pid, host } : { state: "ambiguous", reason: `owner.lock pid ${cur.pid} has no host; its PID namespace is unknown` };
    if (host !== this.host) return { state: "ambiguous", reason: `owner.lock belongs to host ${host}; a foreign pid proves nothing` };
    return this.alive(cur.pid) ? { state: "live", pid: cur.pid, host } : { state: "stale", pid: cur.pid, host };
  }

  acquire(): boolean {
    mkdirSync(dirname(this.path), { recursive: true });
    const body = JSON.stringify({ pid: process.pid, id: this.id, host: this.host });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try { writeFileSync(this.path, body, { flag: "wx" }); return true; } catch { /* exists */ }
      const seen = this.inspect();
      if (seen.state === "mine") return true;
      if (seen.state !== "stale" && seen.state !== "free") return false;
      try { unlinkSync(this.path); } catch { /* raced */ }
    }
    return false;
  }

  release(): void {
    try {
      const cur = JSON.parse(readFileSync(this.path, "utf8")) as { id?: string };
      if (cur.id === this.id) unlinkSync(this.path);
    } catch { /* gone */ }
  }
}
